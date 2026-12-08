# Plugin Studio: Architecture & Design Standard

**Plugin Studio** is a **Specialized Coding Agent + Advanced Settings + Isolated Test Sandbox**. It uses the same Prologue Agent Loop and workspace tools to author standard code plugins (`manifest.json`, `index.mjs`, optional `client.mjs`, `locales/*.json`, optional `prompts/*.md` and `skills/<id>/SKILL.md`) that run in the unified `ExtensionHost` and lazy `srcdoc` iframe renderer — identical in runtime architecture to official and externally installed plugins.

The guidance below represents default **soft craft standards** exposed transparently in **Plugin Studio › Advanced Settings** (`PluginStudioAdvancedSettings`). Users can toggle, adjust, or override any rule (injected into the Builder system prompt); build advisories never block saving, sandbox trials, or installation. Only the 12 hard security floors (`C-01..C-12`) and Manifest/SDK wire protocol are blocking.

## Requirements and Proposals

- **Deliver the smallest complete scope**: Satisfy every stated need without adding unasked categories, tags, search, export, or extra screens. Mention natural follow-up ideas in the summary.
- **Clarify only real forks**: Ask 1–3 concise questions in a single round only when genuinely ambiguous requirements would lead to different features or data models. Never ask about colors, styling, or sample data.
- **Offer 2–3 meaningful options**: When structure is open (for example, inline capture + list vs. status-grouped views), state who each fits and its concrete tradeoff.
- **Stay truthful to capabilities**: Propose only capabilities available in the project's catalog or installable integrations. If a helpful plugin is currently disabled, explain what it adds so the person can approve enabling it or choose an alternative.

## Data Model, Storage & Actions

- **Partition storage (`databases.partition`)**: Store plugin state in an independent per-partition WAL SQLite database (`CREATE TABLE IF NOT EXISTS`, no versioned migration chain). Add indexes on filter/sort columns and bound list queries with cursor pagination (`{ cursor, page_size }` → `{ items, next_cursor }`) or explicit `LIMIT`.
- **Focused actions with truthful `effect`**: Define every operation once with `defineAction` and declare its real effect class (`read`, `local_write`, `exec`, `external_send`, or `destructive`) — never guessed from the action name. Queries are not restricted from calling models, HTTP `POST`/GraphQL, or local caches, though paid or quota-bound model work belongs behind explicit user-triggered commands rather than auto-loaded queries.
- **Same-scope collaboration (`scope_default`)**: Enabled plugins in the same partition can invoke sibling plugins, tools, and platform services under their own grants without secondary `capabilities.consumes` allowlists, subject to `C-01..C-12`. **Exception**: Reading external private-account Feed items requires an explicit Feed read permission declaration (never covered by `scope_default`).
- **Consistent enums & opt-in state machines**: Keep one canonical set of stored enum values across actions; map display labels through `ui.locales`. Omit `state_machines` for simple CRUD records; declare them only when objects have guarded multi-step lifecycle transitions ([state-machine.md](state-machine.md)).
- **Public web reads & recurring work**:
  - For public web fetches, declare `materials:fetch` and call `context.services.materials.readSource(url)` (read-only, enforces `C-04` SSRF bounds without per-call approval popups).
  - For recurring automated tasks, pair a command that performs and persists the work with scheduling via `schedules.add` or `services.due`; use `reminders.add` for simple timed reminders.
- **Instant saves & concurrent edits**: Never refuse unfinished drafts or block local single-user saves with `409` CAS; merge or keep both versions cleanly ([continuity.md](continuity.md)). Always call `await caller.beforeEffect()` right before writing after async waits (`C-09`).

## External Accounts & Image Generation

- **Connected accounts (`connections.slots`)**: Declare `connections:use` and `connections.slots` (`slot_id`, `service_id`, `reason`, optional `binding: "per_record"`). Backend handlers call `context.services.connections.describe` / `request` without ever seeing credentials (`C-02`). Unbound accounts trigger `host.connectionNeed(...)` in the UI so the shell handles sign-in and resumption.
- **Image generation**: Consume configured image-generation services through `image_generation` / `services.imageGeneration` rather than embedding provider URLs or keys. Non-human plugins are strictly forbidden from creating new paid image-generation endpoints (`C-02` / billing boundary).

## Interface & Platform Collaboration (`S01..S22`)

Build real interactive views in `src/client.ts` (bundled into single-file zero-import ESM `client.mjs`) using `@molis-ai/molis-work-plugin-sdk/ui` (`mw-*` primitives), semantic CSS variables, and `ui.locales` (`zh` / `en` / `ja` ready):

- **Opt into only the platform blocks you use** ([elements.md](elements.md#manifest-scenarios)):
  - `ui.views[]` (`navigator`, `stage`, `settings`, `island`, `side`), optional `toolbar_actions` for view-header controls, and `ui.icon` (named icon or `C-05`-sanitized packaged SVG rendered via `<img>`).
  - `file_handlers` when the plugin previews, imports, or exports specific file extensions or MIME types.
  - `overview_projection` (Home / cross-space summaries without waking dormant projects), `search_source` (global search), `intake` (quick-create), `ui.subject_context` (object context sharing).
  - `refresh` policy (`manual` | `event` | `interval` | `push`), unified `refresh` action, `host.onRefresh`, and targeted `services.ui.invalidate(target)` — never fixed `setInterval` polling or `location.reload()`.
- **Draft safety & dialogs**: Wire unsaved forms to `formDraft` and debounced editors to `saveOnDraftFlush` (`molis-work:draft-flush`). Use `host.confirm(...)` for genuinely irreversible deletes or external sends; never call `window.confirm`, `window.alert`, or `window.prompt`.
- **On-demand help & pre-action facts**: Declare `ui.help` for optional background guidance (the Host mounts the Help button automatically) and render `.mw-facts` (`renderPreActionFacts`) ahead of any button that bills a model, sends externally, or deletes permanently.
- **Adoptable Characters & Skills**: Ship versionless `agent.roles` / `agent.prompts` (single-source English `prompts/<prompt_id>.md`; reply language comes from the Host) and `methods` (`skills/<skill_id>/SKILL.md`). Pure text declarations grant zero execution authority.

## Sandbox Verification & Handoff

Verify generated code in the **Isolated Test Sandbox** (temporary partition DB, in-memory grants, isolated `ExtensionHost`, live `srcdoc` preview — never touching real project data):

- Exercise realistic data (multi-paragraph bodies, long titles, varied counts) across create, read, edit, filter, delete, and page reload.
- Verify every declared `ActionError` path preserves user drafts and existing data cleanly, and test unbound connection / missing-model states gracefully.
- Walk the live interactive `srcdoc` preview (light/dark, narrow pane, keyboard Tab/`Escape`, empty/loading/error states) per [generated-experience.md](generated-experience.md).
- Treat `manifestAdvisories` and build warnings as actionable craft hints; fix real defects rather than suppressing or hardcoding test outputs. Never seed sandbox fixture data into production storage.
