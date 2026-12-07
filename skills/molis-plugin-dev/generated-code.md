# Generated Plugins: Implementation (Code Agent Standard)

Every generated plugin is a standard code package identical in architecture to official plugins: its backend runs in the unified `ExtensionHost` process and its pages render inside on-demand lazy `srcdoc` iframes. In **Plugin Studio** (a specialized Coding Agent + **Advanced Settings** + **Isolated Test Sandbox**), you write standard plugin code in an isolated draft workspace and build, install, and verify it in a sandbox with a temporary partition database and live `srcdoc` preview. Users can toggle, customize, or add development rules in **Advanced Settings** (injected into your system prompt as soft guidance); the platform enforces **Non-Interference** (never blocking builds or installs for non-security style/format warnings, and plugins never nanny users).

## Workspace Layout

A generated plugin uses the exact same package format as official plugins:

- `manifest.json`: unique `plugin_uuid` identity, actions, permissions, `databases.partition`, `ui.locales`, and opt-in `S01..S22` blocks.
- `src/index.ts`: default export is `PluginDefinition` (`definePlugin` from SDK), compiled to `index.mjs` for `ExtensionHost`.
- `src/client.ts` (optional): page script compiled to `client.mjs` for the `srcdoc` iframe.
- `locales/<lang>.json`: one file per language declared in `ui.locales.available` (`zh` / `en` / `ja` ready and extensible; see [text-and-appearance.md](text-and-appearance.md)).

Import only `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-contracts`, and pure-JS packages listed in `package.json` (npm lifecycle scripts never run). Keep all files inside the draft workspace.

## Implementation

- **Actions:** write each action with `defineAction(definition, handler)` so literal `input_schema` infers strict input types. Queries read; commands declare their effect class (`local_write`, `external_send`, `destructive`, etc.). `start(context)` returns actions and page contributions.
- **Platform services:** obtain services from `context.services` (`database`, `model`, `connections`, `materials`, `artifacts`, `background`, `ownerFiles`, etc.). All enabled plugins in the same partition receive service access gated by `UnifiedPermissionService`: reads and local writes follow same-scope default-ALLOW (`scope_default`); local inspection (`local-tools:read`, `commands:read`), command execution, and external sends (`terminal:run`, `vcs:run`, `materials:fetch*`, `connections:use`, `sources:*`) must be declared in the Manifest and approved at install/enable. Any permission declared on an action must also be declared in the Manifest; actions that execute commands, send externally, or use the person's accounts declare those permissions on the action so callers must hold them rather than borrowing the provider's. See [host.md](host.md).
- **Storage:** declare `databases.partition` (`CREATE TABLE IF NOT EXISTS`, fixed v1 during pre-release) and read/write through `services.database`. Perform writes in `transaction(caller.beforeEffect, tx => …)` with a synchronous callback.
- **Concurrent actions:** any action awaiting a model or external service declares `scheduling: "concurrent"` and calls `await caller.beforeEffect()` right before writing.
- **Errors:** declare codes once with `defineErrorCodes(prefix, …)` and throw `ActionError`; the Host localizes them at the exit boundary. Never hardcode localized error prose or expose raw stack traces/internal keys.
- **TypeScript & dates:** narrow inputs under strict TS, default missing optional fields on existing records naturally, and use real `new Date()` instead of hardcoded dates.
- **UI copy & user text:** keep user content verbatim; put every UI string in `ui.locales` using SDK `t` / `say` / `format`. Never branch on binary `zh` / `en` or compare against translated labels in business logic.

## Shift-Left Craft, Performance & Platform Integration

Because the platform removed runtime CPU/SQL kill threats and nanny rejections, build clean engineering habits directly into plugin code (configurable in Studio **Advanced Settings**):

- **Bounded queries & pagination:** index filter columns and bound list reads with `LIMIT` or `{ cursor, page_size }` cursor pagination; avoid unbounded full-table scans or joining giant bodies into every list query.
- **Non-blocking execution:** never write unbounded synchronous loops or heavy blocking CPU work; keep batch steps lightweight and guard network/model calls with clean error recovery.
- **Graceful fault handling:** default missing optional columns when reading stored rows; map non-2xx, malformed, or failed external calls to declared `ActionError` codes so the UI preserves user drafts.
- **Zero nannying:** persist normal writes directly without blocking incomplete drafts or stacking redundant confirmation dialogs; reserve confirmation for genuinely destructive deletes or external sends.
- **Opt-in `S01..S22` & refresh/limit sovereignty:** declare only the standard Manifest blocks your plugin genuinely uses (see [elements.md](elements.md#manifest-scenarios)). Own your `refresh` policy (`manual` / `event` / `interval` / `push`), implement unified `refresh` + frontend `onRefresh`, emit scoped `invalidate(target)` on change (never hand-write blind `setInterval` polling or `location.reload()`), paginate with cursors, and stream large payloads via `BlobHandle` without silent truncation.

## Calling Platform Capabilities

- **Synced tables grow by adding only:** only add synced tables or columns—never rename or drop them—and make new columns nullable or give them a `DEFAULT`. Devices on other versions preserve unknown columns; missing columns retain local values or take defaults (`NOT NULL` without a default creates a user-resolvable conflict). Incompatible changes ship as a new plugin UUID.
- **Cross-capability default-ALLOW (`scope_default`):** invoke enabled sibling plugins, tools, and platform capabilities in the same partition via `context.services.actions` (Bucket C hard security floors only—no secondary `consumes` allowlist).
- **Stable idempotency keys:** when an external capability accepts `idempotency_key`, derive and persist a stable business-intent key (for example `publish:${draft.id}:${draft.revision}`) before calling, reusing it across retries of the same intent. Never generate `Date.now()` or random keys per retry, and never ask the user to type internal keys.
- **Network with the person's account:** declare `connections:use` and `connections.slots`, then call `services.connections.request(slot_id, { url, method?, headers?, body? })`; the Host injects credentials the plugin never sees. Declaring `connections:use` without slots still loads (signaling permission for plugin-initiated delegated calls to reach connected accounts without providing `services.connections`).
- **Models:** follow [generated-ai.md](generated-ai.md) (`defineInstructionPrompt`, `instructed`, `services.model.complete`).

## Verification

Build, install, and test inside the **Isolated Test Sandbox** (temporary partition DB + `ExtensionHost` test process + live `srcdoc` preview). Cover happy paths, every declared error code, and persisted state. Outside services and models use stand-ins in automated checks, so assert output shapes and your own stored data.

## What Not to Do

Never delete meaningful tests or hardcode example outputs to make checks pass. When a check fails, fix the real root cause.
