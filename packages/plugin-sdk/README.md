# Plugin author interface (Public Plugin SDK)

`@molis-ai/molis-work-plugin-sdk` is the public author SDK shared by **outside plugin authors, Plugin Studio and built-in plugins**. It depends only on the public contract package `@molis-ai/molis-work-contracts` (no private workspace dependencies). It provides Manifest declaration and validation, type-safe action definitions, partition databases and merge tools, pagination primitives, the draft and refresh bridges, UI parts and internationalization tools.

Built-in plugins, locally created plugins, Studio plugins and third-party plugins installed from a package all use the same SDK, the same Manifest protocol and the same runtime contract. The logic is identical for all of them.

Wording in this document follows three layers. **Contract** rules are what the Host enforces or refuses; they use "must" and "the Host refuses". **Guidance** is craft advice the platform does not enforce; it uses "prefer", "we recommend" and "avoid". Rules that bind only code inside the Molis Work repository are collected under "In this repository" at the end.

## Plugin identity and the Manifest protocol

- **No version number, one UUID identity (contract)**: each plugin is identified by a unique `plugin_uuid` plus the content digest of its package. A plugin has **no version number** (do not write `version`, `compatible_from` or `upgrade_compatibility`), and there is no runtime or install-time signature check. `publisher.publisher_id` is an ordinary author identifier (different plugins may share a name; when AI discovery meets candidates with the same name, it returns all of them so the context can judge). An upgrade is the same as installing a new plugin with a new UUID. When data really must carry over, declare the previous plugin's UUID with the optional `supersedes`.
- **Security blocks refuse unknown keys; evolving blocks parse leniently (contract)**:
  - `parsePluginManifest` and `parsePluginPackageManifest` refuse (fail closed) unknown keys in retired fields (`version`, `consumes`, `signature`, `capabilities.consumes`) and in the security blocks (`databases`, `owner_files`, `permissions`, `local_access`). This stops a retired declaration or a typo from silently widening authority.
  - Evolving blocks (`agent`, `sync`, `refresh`, action extension properties and so on) ignore unknown keys leniently at runtime. During development and packaging, `manifestAdvisories(authoredManifest, files?)` prints non-blocking advisories (file position, field path, refresh declaration suggestions, and the missing-language keys `locale_notes`). The CLI packaging entry is `molis-work plugin pack` (see [Author checks](../../skills/molis-plugin-dev/elements.md#core-design-rules)).
- **Core Manifest extension blocks**:
  - `limits.source_pull` is the default budget declaration for public feed pulls. Its optional fields are `max_items` (the most materials to save), `max_bytes` (the most body bytes to save in total) and `deadline_ms` (milliseconds); each must be a positive safe integer. A single request may override each one. When both sides omit a field, the service default behavior applies. The provider's limits and the transport's read protection always apply.
  - `databases.partition`: declares a separate WAL partition database (stored at `<partition>/libraries/<plugin_uuid>.db`). Business transactions use `database.transaction(caller.beforeEffect, tx => ...)` (the callback must be synchronous).
  - `overview_projection`: declares the home page overview row projection (`overviewRows(tx)`, `overviewEventWindowEnd`), read directly with zero wake-ups. It does not write `databases.home` or `databases.project`.
  - `file_handlers` declares the extensions or MIME types the plugin can handle. A material reader uses `extract_action` to refer to an action this plugin has already declared, and may list directory names to skip in `skip_directories`. A caller that holds `materials:read` looks up the matching entries of this partition with `context.services.materials.extractors({ path, mime_type })`; omit the arguments to list all of them. The plugin action that the lookup returns still goes through the existing action permissions.
  - `ui.icon`: declares a custom SVG icon inside the package. The Host sanitizes it under `C-05` and injects it into workbench navigation and cards.
  - `toolbar_actions`: declares quick-action entries the plugin attaches to the workbench top bar.
  - `ui.locales`: contains only `default`, `available` (valid `LOCALE_TAG` values) and `text_prefix` (must not be `common` or a platform-reserved prefix). Language files are `locales/<lang>.json`, identified by `owner` (`plugin_uuid`). The tools `localizeManifestActions` / `localizeManifestPermissions` help fill in key references.
  - `methods` (Skill declarations) and `agent` (role and prompt declarations): a Skill has no version number and takes effect on save. There is no hard business count limit on Skills; only the platform's technical/DoS limits remain. The Manifest's top-level `prompts` correspond to one English `prompts/<id>.md` each, and a Skill's body corresponds to `skills/<id>/SKILL.md`. Import folders with `skillFromFolder` and show them with `stripSkillFrontmatter`; see [frontmatter and the model catalog](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter).

## Action definitions, type inference and the error model

- **Type-safe action definitions**: declare actions with `createActionDefinition(id, shape, ...)` (`ActionShape = "query" | EffectClass`) and `defineAction`. Derive strongly typed input with `InferActionInput<typeof schema>`, `inputSchemaFor<Iface>()(schema)`, `objectSchema`/`arraySchema`/`nullableSchema` and `bindActionHandler`, so handlers do not hand-write an `input as T` cast. Always add `as const` to `enum` and literal fragments, write `maxItems` explicitly on tuples, and use `nullableSchema` for nullable fields.
- **Call control and permission re-checks**:
  - Public actions call each other through `context.services.actions.invoke` / `invokeQuery`. Ordinary reads and writes inside the same enabled partition pass by default (`scope_default`); you do not need a second allow-list in `capabilities.consumes`. High-risk side effects, cross-partition calls and reads of a Feed on a private external account are checked by the Host's `UnifiedPermissionService`, which the Host enforces.
  - An action that waits for a model or an external network must declare `scheduling: "concurrent"`. Before any write to disk it must call `await context.beforeEffect()` (or the `beforeWrite()` that `bindOwnerPluginAction` provides) to re-check cancellation and revocation (`C-09`). A nested call keeps the outer check through `retainActionAuthority`; a long task can use `createExecutionLifetime`.
  - An HTTP route forwards to the action catalog through `bindPluginActionRoute`. A route must not call business code directly as a fallback when the action service is missing.
- **Unified error model**: declare `<owner>.<reason>` business error codes with `defineErrorCodes("<owner>", { ... }, recoveries?)` and map them to a standard `kind` (`invalid | forbidden | not_found | conflict | too_large | rate_limited | cancelled | internal | upstream | unavailable | timeout`). The third argument gives each code its default next step (`retry`, `retry_save`, `check_result`, `open_model_settings`, `reconnect`, `adjust_materials`). The throwing function is `(message, text, details?, recovery?)`. The key `text` (`{ key, args }`), which is the words a person reads, is required, and `message` is for developers only. Arguments use text, numbers, or `listArg` / `numberArg` / `dateArg`, and the display exit lays them out in the reader's language. `actionErrorResponse` / `actionErrorBody` / `actionErrorFromResponse` handle HTTP mapping and restoring; they always read errors by shape (never `instanceof`) and expose no internal stack or raw path. See [the errors section of the plugin development handbook](../../docs/platform/PLUGIN-DEVELOPMENT.md).

## Actions and judgment consumption scenes

A plugin takes part in platform aggregation and judgment through unified actions and standard protocols. No Host special-case list is needed:

- **Search sources**: `defineSearchEntriesAction` / `bindSearchEntriesHandler` declare entries for the global search index. A changing action declares `invalidates: ["search"]`.
- **Object context and state**: `defineSubjectContextAction` provides the object body (paged with `subjectContextPage`). The object state protocol follows `molis.subject-state.v1`.
- **Workflows and usage places**: `defineWorkflowContentActions` / `bindWorkflowContentHandlers` and `workflowStartPage` connect to the workflow content station. `defineActionUsagesAction` / `referencesAction` report upward where an action is referenced. `defineWorkEventsAction` declares work events in a time window.
- **Presentation and action surfaces**: `definePresentationValuesAction` / `bindPresentationValuesHandler` and `definePresentationOverviewAction` connect to the project home page and presentation composition. The `/presentation` subpath exports `validatePresentationDeclaration`, `presentationFormFields`, `presentationText`, `assertSurfaceDescription` and `assertMaterialRef`.
- **Work delegation and action cards**: an action may declare `action.delegation` (extracted by `extractActionDelegation`). Action cards share `draftActionCard` / `runActionCard` / `dismissActionCard` / `actionCardStatus` / `actionCardView` (single-claim execution; cancelling or revoking leaves zero further writes).

### Showing action results

An action may declare an optional `action.result_view` (`summary`, `title_pointer`, `text_pointer`, the model truncation marker `truncated_pointer`, and an optional in-workbench `link.href_template`). It picks a scalar summary from the original output by JSON Pointer. It runs no code and does not change the business return value. Generate in-workbench addresses with `objectLink`, `objectLinkTemplate` and `objectLinkAt`; do not hand-build query strings.

## Partition sync, concurrent merge and pagination primitives

- **Cursor pagination**: the root entry exports `pageByKey`, `pageCursor`, `readPages`, `collectPages`, `subjectContextPage` and `workflowStartPage`. Use them instead of any hardcoded business list limit or silent `.slice()` truncation. The consumer passes the opaque `next_cursor` back unchanged. Each page re-checks the current authorization and responds to `execution_signal` cancellation.
- **Concurrent edit merge (`/merge`)**: exports `mergeUnseenItems` and `liveMarks`, which support three-way merge by cell, row or block. A single-machine edit must never block the person's save with a CAS conflict or discard paid AI output. For a conflict in the same place, keep both versions and attach a three-language structured marker, "change made elsewhere".
- **Page time**: use `formatDate(at, style, locale)` from `/ui`. Lists use `month-day-time` to show month, day and time. Version cards use `datetime-numeric` to show numeric year, month, day and 24-hour time. The order and separators follow the language.
- **Local date and first day of week**: the root entry and `/ui` export `localDate(at?, timeZone?)` (the calendar day `YYYY-MM-DD` in the local or a given time zone), `addLocalDays(date, days)` and `firstDayOfWeek(locale?)` (`Intl.Locale` week info, 1 = Monday ... 7 = Sunday; falls back to Monday when the engine has no data). Avoid `toISOString().slice(0, 10)` for "today", because that is the UTC day. `renderCalendar` lays out the week by the first day of the week of the UI language.
- **Multi-device sync documents**: `createSyncDocument`, `createSyncConflictState` and `SyncDocumentOwner` (`authorizeKey` / `locate` / `belongsToProject`) provide additive-only, lenient sync helpers. Secrets must never travel through sync relay (`C-02`).

## Settings

For a plugin settings page, prefer declaring serializable entries with the Manifest's `settings_entries` and registering the matching `settings.read` / `settings.write` actions (the contract is in `@molis-ai/molis-work-contracts/platform/settings`). A write action carries a `request_id` and reads the effective value back inside the transaction. The later write wins (`expected_revision` is an optional observed field; a single person's write is not refused by CAS). It returns the overwritten layer's original value as `previous`, so the person can undo in one click. When you need custom interaction, you may declare a `slot: "settings"` view.

## Blueprint body

The `/blueprints` helpers validate the declared structure of the blueprint body `Blueprint`, `BlueprintPart` and `BlueprintProposal`, and align with the contract `@molis-ai/molis-work-contracts/platform/blueprints`.

## Rich text subpath `/rich-text`

`@molis-ai/molis-work-plugin-sdk/rich-text` provides `renderRichText` and `richPlainText` (GFM Markdown parsing plus allow-list HTML sanitizing; links keep only `http(s)`; fenced code blocks keep the original text and line breaks).

These three parsing and sanitizing dependencies are declared as the SDK's **optional `peerDependencies`**, so an ordinary plugin does not pull extra third-party packages when installed offline. A plugin that uses `/rich-text` must add the matching ranges to its own `package.json`:
- `micromark@^4.0.2`
- `micromark-extension-gfm@^3.0.0`
- `sanitize-html@^2.18.2` (a TypeScript project may add `@types/sanitize-html`)

The root entry, `/highlight` and the other subpaths do not load these three packages.

## Subpath entry overview

Every subpath is declared in `exports` of [package.json](package.json) and exported through `dist`. Do not deep-import `src/`.

| Subpath | Role and core exports |
| --- | --- |
| `.` | `definePlugin`, `pollingSource`, `parsePluginManifest`, `manifestAdvisories`, `defineAction`, `bindActionHandler`, `defineErrorCodes`, `pageByKey`, `redactSecrets`, `SECRET_TOKEN_PATTERNS`, `canonicalJsonText`, `objectLink` and more |
| `/ui` | Mount a page on the root node the isolated frame already has, with `mountPluginStage(host.root, …)`. Parts (`icon`, `renderButton`, `renderAlert`, `renderComposer`, `renderPresentationForm` and more) return HTML. Text and appearance tools include `t`, `say`, `format`, `parseLocalePack`, `resolveManifestText`. |
| `/browser` | Zero-import browser DOM tools (`placeFloating`, `followScroll`, `requiredQuery`, `pluginRequest`, `jsonComparisonText`), plus `stepOf` for read failures (the next step the failure names), `isAbort` and `createFailureToast`. A page hands every failure to the shared failure view: inline use `molisWorkRequest.show(el, error, fallback, steps)`, and for a notice bar use `createFailureToast`. They carry a diagnostic number and the next step the failure names. Do not read a failure as text (`error.message`) and draw it yourself. |
| `/page-drafts` | `DraftStore`, `formDraft`, `saveOnDraftFlush`: bind the platform `host.drafts` and the `molis-work:draft-flush` save-before-leaving flow (10-second confirmation, saves text drafts only, never saves passwords or hidden fields) |
| `/page-work` | `createPageWork`, `followSave`: an editor that stays open to typing while it writes, opens the last thing chosen, and the save line beside its title |
| `/refresh` | `createRefreshHandlers`: bridges `host.onRefresh` and `host.invalidate` (merges refreshes by view visibility; revocation and uninstall abort the `AbortSignal` automatically) |
| `/open-record` | `createOpenRecordHandler`, `markRecordText`: respond to the shell's `open-record` navigation and highlight search hits |
| `/page-globals` | Type-only declarations of the globals the Host injects (`window.molisReflow`, `molisComposer`, `molisCopy`, `molisBusy`, `molisAutosave`, `molisAnnounce`, `molisOptimisticToggle` and more), with no runtime code |
| `/diff-view` | Line-by-line comparison view (`compareTexts`, `compareChange`, `compareHunks`, `renderDiff`, `parseUnifiedDiff`); the caller passes the words and escaping. A page that folds unchanged lines (`fold_context`) opens them with `bindDiffFolds` from `/browser` |
| `/highlight` | Zero-import incremental code coloring (`codeTokens`, `growCodeTokens`, `diffRowTokens`, `codeLanguage`) |
| `/whole-units` | Zero-import whole-character truncation (`cutHead`, `cutTail`, `cutCharacters`, `cutWithEllipsis`) |
| `/merge` | Page-side concurrent merge helpers (`mergeUnseenItems`, `liveMarks`) |
| `/oauth` | Connector OAuth declaration templates and the placeholder grammar (`oauthPlaceholder`), shared by Manifest validation and Host interpretation |
| `/presentation` | Presentation declaration validation and text/form projection (`validatePresentationDeclaration`, `presentationFormFields`, `assertSurfaceDescription`) |
| `/state-machine` | On-demand voluntary state machine declaration validation and transition helpers |
| `/subtask-conversation` | Sub-task float controller (`createSubtaskConversation`, `createAgentSubtaskSource`) |
| `/prompt-commands` | Slash prompt command parsing helpers |
| `/skill-ref` | Stable keys for Skill references (`skillRefKey`, `skillSelectionKey`) |
| `/execution` | Execution lifetime (`createExecutionLifetime`) and the stable entry for action declaration checks |

### Sub-task conversation float

Declare `subtask-conversation` in the Manifest's `ui.style_features`. When you use the input bar, also declare `composer`. The float has its own page frame, and the body scrolls between the title and the input bar. Closing the float returns focus to the control on the original page that opened it.

Inside your own frame, use `renderInteractionQuestion`, `renderInteractionOperation` and `renderInteractionNextSteps` from `/ui` to show questions, operations and next steps. Pass fields, options, state and action identifiers. The components show labels and original text as plain text; a choice group uses `aria-checked` for a single choice and `aria-pressed` for multiple choice. The page link of an operation accepts only in-workbench paths.

`renderSubtaskConversation` from `/ui` and `createSubtaskConversation(root, options)` from `/subtask-conversation` provide the unified sub-task float reads, parent-child navigation, named actions and unified input hookup. An unconfirmed command checks the persistent receipt along `source.check(target, requestId, signal)`; it does not guess success from cancellation or the current running state. When a sub-task opens in the conversation's own tab, pass `input: "bar"`: words are sent to it from the workbench's composer, and on leaving, the page mounts its own input again.

### One plugin with several capabilities

Use `definePlugin({ manifest, start })`. In the same Manifest, declare a service in `connection_services`, a `source` in `integrations` referring to its `service_id`, and the actions in `actions`. Return `{ sources: { [integration_id]: pollingSource({ manifest, createProvider }) }, actions }`. Each source gets its own provider for each binding. Omit unused contributions. An empty `entrypoints` list is for methods with packaged bodies or a blueprint.

### Web search integrations

Declare one `web_search` integration per searchable service in the Manifest. Each account is selectable as one search source. Supply a `web_search` entry keyed by that integration's `integration_id` on the running contribution. Its `search({ query, count }, control)` returns `{ ok: true, results }` or a structured provider refusal. A connected provider declares `connections:use`, its service's public origins and, for a POST search, `read_methods: ["POST"]`. It sends the request through `control.account.request`. The Host attaches the selected account's credential.

## Team realtime rooms

Declare `realtime: { rooms: true }` to use `connectRealtimeRoom` from the SDK’s `./realtime-room` export. The Host scopes a room to the signed-in tenant, project and plugin. Submit stable operations through the room and render presence separately. Close the room when its owning view unmounts.

## In this repository

These notes bind only code inside the Molis Work repository, not outside plugin authors.

- Before publishing to npm, the package is marked `private: true` in the repository.
- The `public-sdk-private-dependency` guardrail enforces that the SDK depends on no private workspace package. `tests/plugin-sdk-exports.test.ts` guards that every `define*Action` / `bind*Handler` helper meant for plugin authors is exported from this package.
- The public implementation entries are [src/index.ts](src/index.ts), [src/manifest.ts](src/manifest.ts), [src/package-manifest.ts](src/package-manifest.ts), [src/manifest-advisories.ts](src/manifest-advisories.ts) and [src/manifest-text.ts](src/manifest-text.ts). For the key references that `localizeManifestActions` / `localizeManifestPermissions` fill in, see the Feed's action word list [manifest-action-text.ts](../../plugins/native/feed/src/manifest-action-text.ts).
- When you change a public export or the shape of an action or Manifest, state the effect on plugin authors in the PR description (see [CONTRACT-CHANGES](../../docs/system/CONTRACT-CHANGES.md)).

### Local development and examples

For a minimal plugin assembly, compare [examples/plugin-sample/README.md](../../examples/plugin-sample/README.md) and [examples/plugin-sample/index.mjs](../../examples/plugin-sample/index.mjs). Run the build and type check from the repository root:

```bash
pnpm --filter @molis-ai/molis-work-plugin-sdk typecheck
pnpm --filter @molis-ai/molis-work-plugin-sdk build
```

## Development requirements

- Owns: the stable public SDK shared by plugin authors and the platform: Manifest declaration and parsing (no plugin version number), non-blocking `manifestAdvisories`, action and input type inference, the unified error model, partition databases and merge/pagination primitives, the draft and refresh bridges, UI, text, rich text and comparison-view parts, and execution lifetime tools.
- Does not own: Host internal assembly and storage implementation, permission persistence, an auto-publishing plugin marketplace or runtime signature checks.
- Public entry: `@molis-ai/molis-work-plugin-sdk` (`src/index.ts`) and every subpath declared in `package.json` (`/ui`, `/browser`, `/page-drafts`, `/page-work`, `/refresh`, `/open-record`, `/page-globals`, `/rich-text`, `/diff-view`, `/highlight`, `/whole-units`, `/merge`, `/oauth`, `/presentation`, `/state-machine`, `/subtask-conversation`, `/prompt-commands`, `/skill-ref`, `/execution`), exported through `dist`, with no deep imports into `src/`; contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts` (the public author surface and the only workspace dependency; it must never depend on any private workspace package, enforced by the `public-sdk-private-dependency` guardrail); `micromark`, `micromark-extension-gfm` and `sanitize-html` are only optional `peerDependencies` of `/rich-text`. For direction see [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1.
- Invariants:
  - Purity of the public release surface: the SDK depends only on `@molis-ai/molis-work-contracts`; `/highlight`, `/whole-units` and `/browser` stay at zero runtime imports; the `/ui` bundle contains no Node built-in modules; only `/rich-text` loads the optional Markdown/sanitizing peers.
  - No version, no signature, strict security blocks: plugins, Skills and Characters have no version number, and there is no runtime signature or publisher trust tier. Unknown keys in retired Manifest fields (`version`, `consumes`, `signature`, `capabilities.consumes`) and in the security blocks (`databases`, `owner_files`, `permissions`, `local_access`) are refused (fail closed). Forward-compatible non-retired top-level fields and evolving-block fields are ignored leniently, and `manifestAdvisories` gives non-blocking advisories. Skills keep only the `[L5]` technical/DoS limits and have no arbitrary business count limit.
  - Identity is bound by the Host: the project, the person, the install identity, the session ownership (`hostBoundSession`) and `beforeEffect()` are all bound by the Host and cannot be overridden by business input arguments. An old client handle after a stop, a crash or a revocation is always refused (`C-09`).
  - Input inference is no wider than the runtime: the type derived by `bindActionHandler` + `InferActionInput` must align strictly with the runtime JSON Schema (`as const` on `enum`, `maxItems` on tuples, `nullableSchema` for nullable fields, no conditionally spread properties). Handlers add no new `input as X` casts.
  - State machine and text boundaries: a state machine is an on-demand voluntary declaration, validated through the shared `/state-machine`. `ui.locales` accepts only `default`/`available`/`text_prefix`, and a word pack body must not contain raw HTML characters (`C-05`). Text tools read the language from the process context and do not cache static translations. A `ui.icon` SVG is sanitized by the Host.
  - Unified pagination, draft and refresh contracts: long lists use `pageByKey` / `pageCursor` cursor pagination and are never silently truncated. `DraftStore` / `saveOnDraftFlush` respond to `molis-work:draft-flush`. `host.onRefresh` aborts the `AbortSignal` on revocation and unload. Every `define*Action` / `bind*Handler` helper meant for plugin authors must be exported from this package (guarded by `tests/plugin-sdk-exports.test.ts`).
  - When you change a public export or the shape of an action or Manifest, state the effect on plugin authors in the PR description (see [CONTRACT-CHANGES](../../docs/system/CONTRACT-CHANGES.md)).
- Run after a change: `node scripts/run-tests.mjs tests/plugin-sdk-exports.test.ts tests/plugin-sdk-subpaths.test.ts tests/plugin-manifest.test.ts tests/plugin-declaration-rules.test.ts tests/action-input-types.test.ts tests/action-error-model.test.ts tests/plugin-action-route.test.ts tests/execution-lifetime.test.ts tests/plugin-sdk-page-drafts.test.ts tests/ui-text-manifest-locales.test.ts tests/ui-text-bundle.test.ts tests/security-invariants-state-machine-declarations.test.ts tests/skill-pack-declarations.test.ts tests/presentation-surface-contracts.test.ts tests/action-cards.test.ts tests/plugin-sample.e2e.test.ts`
- Related handbooks: [skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md), [docs/platform/PLUGIN-DEVELOPMENT.md](../../docs/platform/PLUGIN-DEVELOPMENT.md), [skills/molis-plugin-dev/text-and-appearance.md](../../skills/molis-plugin-dev/text-and-appearance.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
