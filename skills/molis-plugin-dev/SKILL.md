---
name: molis-plugin-dev
description: Build or change a Molis Work plugin, including Studio and external plugins. Use for manifests, actions, grants, plugin views, interaction design, localization and isolated tests. Skip general web design and changes confined to the workbench shell.
---

# Building a Molis Work Plugin

Start from **what the person is looking at** and **what they can do right now**, then declare the Manifest (`packages/contracts/src/platform/plugin-manifest.ts`) and build against `@molis-ai/molis-work-plugin-sdk`. All plugins (built-in, Studio, installed) run identically in independent per-partition WAL SQLite DBs, `ExtensionHost` processes tiered by `local_access` (up to 4 processes, A9), and lazy `srcdoc` iframes.

Use one Manifest without a top-level `kind`. A plugin can combine actions, pages, settings and [sources for external services](integrations.md) in one `definePlugin`. Return only what it implements from `start`, including `{}` when it has no handlers.

For a view, start with [ui.md](ui.md). Identify what the person is doing before choosing controls. A data schema describes what can be stored. It does not prescribe the screen. For action-only work, go straight to the relevant contract.

## Read by Topic

| Topic | File |
| --- | --- |
| Opt-In Manifest blocks (`S01..S22`), `push.kinds`, `refresh`, `invalidates`, `services.due`, `read_groups` | [elements.md](elements.md) |
| `srcdoc` views, choosing a layout, shared controls, drafts, feedback and recovery | [ui.md](ui.md) |
| UI text ownership, language files, dates and `zh`/`en`/`ja` checks | [text-and-appearance.md](text-and-appearance.md) |
| CLI workflow, one schema per action input, `createIsolatedPluginHarness`, `localizeManifestActions` | [authoring.md](authoring.md) |
| Built-in monorepo registration & reference plugin families | [host.md](host.md) · [examples.md](examples.md) |
| External services, OAuth, Feed privacy (`U-01`), remote MCP hints | [integrations.md](integrations.md) |

## Non-Mechanical Plugin Craft Rules

For a draft outside an action handler, call the platform action `agent.draft-text` with `services.actions.invoke(agentHostCapabilities.draftText, { purpose, prompt, material, output: { schema } })`. Supply the plugin's registered prompt id. Read `value` on success and keep `text` when `json_invalid` is true. Omit `output` for a plain text draft.

1. **Identity, no versions & no eager startup grant loops**: Identify by lowercase `plugin_uuid`; write only the top-level fields of `PluginManifest`. Packing and installing refuse an unknown field by name. Same-UUID replacement does not lock `databases.partition` schema (D11); plugins add incremental tables/columns on open, and breaking upgrades may optionally ship as a new UUID with `supersedes`. Do **not** eagerly call `context.requireGrant(...)` in a loop for every Manifest permission during `start()` (`P1-34`) — check grants per action call so partially granted plugins stay usable.
2. **Trusted identity & `C-09` write fences**: Read actor/project/install strictly from `ActionCallContext` (never JSON input). Any action awaiting models, network, or another plugin declares `scheduling: "concurrent"` and runs `await caller.beforeEffect()` right before writing so cancelled/revoked calls perform zero DB mutations.
3. **Non-Interference & limit sovereignty**: Never reject unfinished drafts (except incomplete edits to an already-active judgment rule, `#129`), demand mandatory reason fields, block single-user local saves with 409 CAS (use D6 last-write-wins + undo or 3-way merge), cap or silently truncate business lists/batches (use cursor pagination `pageCursor` / `Page<T>` or process all items with per-item outcomes), or add confirmation modals to reversible edits. Keep required confirmation for irreversible or external effects. See [ui.md](ui.md) for the host API.
4. **Single owner & action delegation**: Never import another plugin's code or query another owner's tables. Call sibling capabilities via `ActionReference` (`{ capability_id }`) through `services.actions.directory` as the caller (`actions:delegate`), and degrade cleanly when an optional sibling plugin is not enabled. External private-account Feed reads require explicit `"feed:read"` permission (`U-01`, never `scope_default`).
5. **Due reminders & typed contracts**: Register timed wakeups via `services.due.register` / `PluginDefinition.onDue` (legacy `services.scheduler.join` is retired; missed runs while offline are not backfilled, D14). Write what an action takes once, in its schema: the handler and the store both read their types from it, with no `input as X` and no second interface ([authoring.md](authoring.md#one-schema-per-action-input)); throw structured `ActionError` via `defineErrorCodes` (`<domain>.*` prefix) so Host translates errors by locale.
6. **Tri-lingual UI & English prompts**: Every user-visible string goes through `ui.locales` (`zh`/`en`/`ja`) and `localizeManifestActions` with matching `{args}`; model-facing prompts stay single-source English (Host injects `reply_language`).
7. **Word lists guard floors, never business flow (decision 90)**: A keyword array or natural-language regex may only make a `C-01..C-12` guard stricter, classify third-party text that has no structured code, or be a one-way veto; comment which. Everything else goes to the model with structured output, or to a structured field written when the fact happens — never write a sentence and read it back with a regex.
8. **Never alter what the person typed (decision 91)**: Store, send and show it exactly as written — no `slice`, first-line cuts, `maxlength` that eats a paste, stripped prefixes or collapsed whitespace (trimming the ends is fine). Too long for a model call: pass it whole as an on-demand material; refuse only at a real `L5` limit. A title is a separate AI-written, editable field.
9. **Whoever owns the fact decides it**: Do not branch on plugin origin or name; read limits from the caller or Manifest and disclose any truncation (`next_cursor` / `omitted`); get results from models only through tool calls — `output: { schema }` for a single call (the Host makes it a required answer tool or native structured output), a registered action/tool for Agent runs — never ask for formatted text and parse it; store `key` / `code` fields, not display text; take "today" from the SDK `localDate` and week start from `firstDayOfWeek`, never `toISOString().slice(0, 10)`. Mark any value you keep hardcoded with the reason (`C-xx`, `L5-xx`, third-party format, decided preset). See `docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` §8.
10. **Fixed versions are yours, named by UUID (batch 111)**: A `pin` handler reads the object as it is now and calls `services.fixedVersions.fix({ object_kind, object_id, artifact_type_id, schema_version, title, content })`; the platform works out the digest (unchanged content answers the newest version, `created: false`), keeps the bytes and records the version in a platform table of your own library, then tells the 成果库. Never write a version number or artifact id onto the object's row, and do not bump its revision for a pin. Anything you store or pass that names one version is an `ArtifactReference` (`{ version_uuid }`), linked as `/artifacts/versions/<uuid>`; line ids and numbers are for display. Pass `services.fixedVersions.readJson` as the last argument of `bindArtifactPreview` / `bindArtifactCompare` / `bindArtifactContinue` so they read your kept content. See [the design](../../specs/unified-partition-plugins/publish-and-reference.md).
