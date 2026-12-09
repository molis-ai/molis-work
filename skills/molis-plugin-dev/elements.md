# Plugin Manifest Reference (`elements.md`)

Manifest types live in `packages/contracts/src/platform/plugin-manifest.ts` (re-exported from `@molis-ai/molis-work-contracts/platform/plugin`). Omit unused blocks; every declared block must be fulfilled at runtime.

## Identity

- **Unique UUID identity**: Every plugin is identified strictly by a lowercase UUID (`plugin_uuid`, version digit 1–8, standard variant). Official built-in plugins keep fixed UUIDs and may display an optional `official` badge; Studio and external plugins allocate a fresh UUID. Reverse-domain namespace locks, SHA-256 `install_id` hashes, and random `installation_generation` keys are retired — `provider_id`, partition database filename, and `UnifiedPermissionService` subject keys all use `plugin_uuid`. When declaring `ui.locales`, avoid colliding `text_prefix` with `common` or `workbench` ([text-and-appearance.md](text-and-appearance.md)).
- **`name` (duplicates allowed)**: Display name only; multiple plugins may share the exact same display name with zero conflict. When Assistant/AI discovers or invokes colliding names without a `provider_id`, the platform returns every visible candidate (UUID, display name, official badge, summary, capabilities) sorted by `provider_id` so AI chooses from context.
- **No plugin version, no runtime signing**: Omit `version`, `upgrade_compatibility`, `publisher.signature`, `manifest_digest` locks, and strict `schema_version` / `host_api_version` locks. Author/publisher fields are display-only.
- **Security blocks fail-closed vs. evolution blocks lenient**:
  - **Fail-closed on unknown keys**: Top-level Manifest keys and security blocks (`databases`, `owner_files`, `permissions`, `local_access`) strictly reject unrecognized keys so a typo or injected field can never silently alter storage, file, or permission boundaries.
  - **Lenient on unknown keys (Postel) + build-time advisories**: Evolution blocks (`agent`, `sync`, `refresh`, `file_handlers`, and action inputs) ignore unrecognized fields at runtime and surface them via non-blocking `manifestAdvisories` during development/packaging. Undeclared fields in action input are stripped before reaching the handler without erroring (preventing caller-injected identity fields) and recorded by field name only in `logs/action-calls.jsonl` under `undeclared_fields`. Write actions where every scoping field is optional (defaulting to "all") should explicitly close that object with `additionalProperties: false` to prevent accidental broad deletes/sends (`C-08`); destructive/external-send targets should be required. To pass arbitrary fields through unchanged to a downstream validator, mark that layer `additionalProperties: true`. Outputs validate declared fields only and pass extra fields through.
- **`entrypoints[]`**: `{ deployment: "local" | "server", entrypoint: "./index.js" }`.
- **`kind`**: All plugins run identically in the single ExtensionHost; assembly follows declared capability blocks (views / actions / integrations / methods) with zero `native` vs `app` privilege split.

<a id="versionless-identity-and-replacement"></a>
## Upgrades Without Plugin Versions

Plugins have no version number. Identity is `plugin_uuid` plus content digest (package digest, or Manifest digest without a package). Unchanged bytes reuse the installation; changed bytes under the same UUID prompt one replacement confirmation (no version ordering, no `validateUpgrade` hook).

- **Upgrading means installing a new plugin**: A separate plugin gets a new UUID and a fresh partition database ([Package and install](authoring.md#package-and-install)).
- **Idempotent database baseline (no platform schema lock, D11)**: Each plugin library declares one idempotent baseline (`CREATE TABLE IF NOT EXISTS`, no `databases.*.upgrades`). Same-UUID replacement does not validate or reject `databases.partition` schema changes — plugins add incremental columns/tables themselves on open (Decision 88 / Ruling 28 D11); breaking changes can optionally ship as a new UUID with `supersedes`.
- **Migrating data from a predecessor (`supersedes`, S14)**: Declare `supersedes: "<old-plugin-uuid>"` on the new app Manifest (never self). Install preview explains the takeover and records a revocable lasting `plugin:read-predecessor:<old-uuid>` grant on confirm (action-as-grant), plus an opt-in checkbox (`inherit_predecessor_grants`, default off) intersecting prior grants with the new Manifest (`C-11`). While granted, the plugin receives same-partition read-only `services.predecessor` (`plugin_uuid`, `database(): PluginDatabaseReader | null`, `files: PluginOwnerFilesReader | null`, WAL SQLite + `O_NOFOLLOW`, `null` when absent). Migration UX belongs to the plugin; the predecessor stays intact as backup.
- **Kept data belongs to the UUID**: Reinstalling the same UUID takes over data kept at uninstall; clearing data on uninstall starts fresh.
- **Uninstall and reinstall NEVER clear grants**: Long-lived grants in `UnifiedPermissionService` persist across uninstall/reinstall/disable and can be revoked anytime in **Settings › Permissions & Grants** (`C-09`).

See [`docs/platform/PLUGIN-DEVELOPMENT.md`](../../docs/platform/PLUGIN-DEVELOPMENT.md#replacing-an-installed-plugin) for the complete flow.

## Permissions & Capabilities

`permissions[]` lists `{ permission, reason, reason_text? }` (no `required` flag — install grants all declared permissions in one step). Optional `reason_text` is a parameterless single-line `TextRef` (≤ 200 chars) explaining in plain words what is read/modified and why. Effective authority = Host grant ∩ Manifest ceiling.

| Permission | When |
| --- | --- |
| `storage:private` | Private key-value store, counters, drafts |
| `artifact:read` / `artifact:write` | Typed Artifact read/publish |
| `ui:register` | Register UI contributions |
| `network:<host>` | Reach a specific host |
| `secret:<name>` | Credential reference (never store raw exportable secrets) |

- **Direct local files, network, terminal, VCS & Personal Space install (uniform rules across built-in and external plugins)**: External and built-in plugins follow identical rules with zero origin whitelists. Plugins bypassing platform services to read/write local files or make raw network requests declare top-level `local_access: { files?: true, network?: true, reason_text }`. Install confirmation explains each sensitive grant cleanly in one line (`local_access`, `terminal:run`, `local-tools:read`, `vcs:run`, default port wiring) and asks once; confirming records a permanent grant in `UnifiedPermissionService` (`local:files` / `local:network` at Home scope; `service:<permission>` at space scope) surviving restarts and reinstalls until `once` or manual revocation (`C-09`), while `C-03` (`~/.ssh`/`.env`/`../`), `C-04` (SSRF), `C-06`, and `C-08` always hold. External code packages are allowed in Personal Space (`<home>/projects/personal/`) with an explicit install warning that the plugin runs across all projects. Plugins using only `services.*` omit `local_access`.
- **Reserved platform capability prefixes**: Plugins cannot declare permissions starting with `dir:`, `local:`, `asset:edit:`, `space:`, `tool:`, `action:`, `mcp-tool:`, `exec:`, `trust:`, `sessions:`, `operate:`, or `service:` (`RESERVED_CAPABILITY_PREFIXES`, refused with `plugin.permission_invalid`). Standard platform-defined plugin permissions (`review:<kind>`, `surface:browser`, `vcs:run`, `workspace:read`, etc.) remain valid.
- **`requires[]`**: Optional companion hint only; never blocks startup (`capabilities.consumes` is retired). Use `action_scenes` for judgment consumption.
- **`capabilities.provides` & resolution**: Indexed by `(provider_id, capability_id, project_id)` where `provider_id` is `plugin_uuid`. `resolveAction` selects the named `provider_id`, the sole in-scope provider if omitted, or returns `actions.provider_ambiguous` listing all candidates sorted by `provider_id`. In grant lists (`required_actions` / `allowed_actions`), entries omitting `provider_id` match platform built-in providers only; targeting a plugin capability must specify its `plugin_uuid`.
- **Same-partition `scope_default` (with explicit Feed read boundary)**: Enabled plugins in the same partition invoke other enabled plugins, tools, platform services, Skills, and connected MCPs by default under their own grants, gated only by `C-01..C-12` (`C-02` secrets, `C-03` paths, `C-04` SSRF, `C-08` irreversible writes, `C-09` manual revocation, `C-11` partition isolation). **Exception**: Reading external private-account Feed items is **not** covered by `scope_default` — same-partition plugins must explicitly declare Feed read permission.

## Install-Time Wiring Prompts

| Declaration | What the user approves | If declined |
| --- | --- | --- |
| `ports.inputs[].default_source` | Bind port X by default to a target plugin UUID's output port | Unbound; user can connect manually |
| `ports.input_groups[].default` | Default input group | No default group |

Clicking Install/Enable is action-as-grant; high-sensitivity permissions or default port bindings prompt once inline (batch checkboxes, never bouncing to Settings) and remain permanent across restarts, replacements, and reinstalls until `once` or manual revocation (`C-09`, human-only). Declining an optional default wiring never blocks installation.

## Partition Enablement

All stateful plugins enable per partition (Personal Space and projects are isomorphic; see [`plugin-registry.generated.ts`](../../apps/local-host/src/plugin-registry.generated.ts)). Required input ports pull in producing companions; explicit companion enablement uses Manifest `dependencies` with `enable_with: true` (e.g. Feed → Inbox). Market cards require catalog `summary` plus a `navigator` or `island` view. Partition storage (`databases.partition`), `person_settings`, `overview_projection`, `push`, `market`, and `dependencies` are detailed in [partitions.md](partitions.md).

<a id="manifest-scenarios"></a>
## Platform Collaboration Scenarios (`S01..S22`), Refresh & Plugin-Owned Limits

Across all **22 multi-plugin aggregation and collaboration scenarios (`S01..S22`)**, the platform defines only serializable Opt-In Manifest blocks, standard interfaces, and infrastructure primitives (unified `refresh` action/event, cursor pagination, binary streaming + `BlobHandle`, single leader-elected multiplexed SSE, targeted `invalidate(target)`, Bucket C `C-01..C-12`, and L5 physical/DoS floors). Never hard-code plugin names, private compile-time plugin registration hooks, fixed business polling intervals, or arbitrary business limits/truncation in platform code.

- **Strict Opt-In**: Declare only the blocks your plugin genuinely uses — omitted blocks mean zero participation, zero wakeups, and zero side effects.
- **Plugin-owned refresh**: Plugins decide whether/when to refresh (`manual` / `event` / `interval` / `push`), whether `refresh` rereads locally or fetches remotely, and which slices invalidate on change.
- **Plugin-owned business limits**: Outside L5 physical/DoS floors (compression bomb ratio, ReDoS step bounds, JSON/token nesting depth, LCS budget, POSIX path limits, Node contiguous `Buffer` limit, JS `2^31-1` timer clamp, SQLite `busy_timeout`, `C-01..C-12`), plugins own all size/count/length/rate limits and paging granularity.

### 1. Refresh and Invalidation

Declare `refresh` on a view, home slice, search source, overview projection, mainline slice, or badges. Every policy field is optional; a surface with `onRefresh` receives its plugin's invalidations even without a policy. A containing page can also receive `{ kind, id }` references from a captured embedded installation in the same partition to reread changes under its own permissions.

```ts
const refresh: PluginRefreshPolicy = {
  action: "notes.refresh",
  revalidate_on_visible: true,
  triggers: ["host.workspace.changed"],
};
```

- `interval_ms` runs while visible (only ceiling is the JS timer max `2^31 − 1` ms). Visibility and focus refreshes opt in independently via `revalidate_on_visible` and `revalidate_on_focus`. `triggers` lists event types already in `events.subscribes` or `HOST_EVENT_TYPES`. Plugin-owned timers remain available.
- On manual, interval, visible, focus, or event triggers, `refresh.action` names the plugin's own capability. `ActionService` passes `PluginRefreshInput` (`topics`, optional `subjects`, `trigger`). Return `{ changed, refreshed_at, revision?, invalidated_topics? }`; unchanged results or matching revisions skip delivery. Without `refresh.action`, surfaces reread directly.
- Commands default to `invalidates: ["self"]` when omitted; set exact topics or `[]` to suppress refresh. For post-execution invalidation, call `services.ui.invalidate(target?)` or `host.invalidate(target?)` (topics: `"self"`, `view:<id>`, `"home"`, `"overview"`, `"search"`, `"mainline"`, `"badges"`, plus optional `subjects` and `revision`). Host binds plugin and partition from the caller; no-op with no receiver; revoked immediately on deactivation (`C-09`).
- Register `host.onRefresh(handler)` and keep the unsubscribe function. `RefreshEvent` delivers `{ trigger, target?, signal }`. Invalidations reread directly without re-running `refresh.action`; the originating page gets no echo. The shell serializes handler runs, coalescing concurrent topics/subjects (whole-surface wins) and deferring hidden surfaces until visible. Abort work immediately when `signal` fires (unmount, partition switch, revocation).
- Non-iframe surfaces receive non-bubbling `molis-work:view-refresh` on their root element. On SSE replay gap, visible surfaces with `onRefresh` receive `{ trigger: "invalidated" }` without a target.

**Build-time advisories**: `manifestAdvisories` flags (non-blocking) unrecognized `action.invalidates` topics (ignored individually), `invalidates` on queries, unsubscribed non-host events in `refresh.triggers`, missing `refresh.action`, `interval_ms < 1000`, and direct `invalidate()` calls without declared views/aggregates.

### 2. Five Limit-Free Platform Primitives

1. **Unified cursor pagination**: `{ cursor: string | null, page_size?: number } -> { items, next_cursor, total? }` with no platform total cap.
2. **Binary streaming & `BlobHandle` bypass**: Native `ReadableStream` / multipart uploads, backpressure NDJSON/SSE streams without cumulative byte/line kill caps, and `BlobHandle` references for large payloads.
3. **Zero silent truncation**: Never `.slice()` business text or rows in platform layers — delegate visual clipping to CSS and chunk long documents for search indexing.
4. **Plugin-declared lifecycle preferences**: Optional `timeout_ms`, `concurrency`, `lifecycle` (`keep_warm` / `idle_timeout_ms` / `stop_timeout_ms`), and `keep_alive`, paired with cooperative `AbortSignal`.
5. **Capability-derived quotas**: Model output budgets derive from the selected model's context window; sync quotas derive dynamically from server plan negotiation.

### 3. Participating in `S01..S22`

**One rule: participation lives on actions and opt-in Manifest blocks; refresh policy lives on blocks.** Platform contribution points are listed in `PLUGIN_CONTRIBUTION_POINTS` (`@molis-ai/molis-work-contracts/platform/refresh`) and inspected via `contributionPolicies(manifest)`:

| Shape | What you declare | Scenarios |
| --- | --- | --- |
| **A · Action roles** | `search_source` (S02, with its own `refresh`), `intake` / `attach` (S05/S19/S07), `composer_source` (S06), `placement_relation` & move/copy (S17), `definePresentationOverviewAction` (S01), background tasks / work events / runs (S04/S08), `action_scenes` (S20) | S01 S02 S04 S05 S06 S07 S17 S19 S20 |
| **B · Projection rows** | `overview_projection { kinds, rolling_window?, event_window_days?, title_text?, refresh? }` (S03), `attention { subjects, waiting? }` (S09) — readable without waking the plugin | S03 S09 |
| **C · Typed exchange & files** | `artifacts` / `process_items` / `file_handlers` (S07), `ports` (S16), `events` (S15), `sync` / `push` (S13) using `Page` and `BlobHandle` | S07 S13 S15 S16 |
| **D · Service & UI declarations** | `background { jobs }` + `services.due` + `PluginDefinition.onDue` (S08), `ui.icon` / `ui.views[].toolbar_actions` / `embeddable` (S11), `actions` / `methods` / `agent` / `memory_scene` (S12), `terminal:run` (S18), `connections` / `connection_services` / `integrations` / `image_generation` / `local_tools` / `local_access` (S21), `ui.help` / `state_machines` / `observation.coverage` (S22) | S08 S11 S12 S18 S21 S22 |
| **Refresh (cross-cutting)** | Block `refresh`, command `invalidates`, `host.onRefresh`, `services.ui.invalidate(target?)` | S01–S04 S09 S11 S15 |

- **Home belongs to the person (S01)**: Provide your `overview` action and object presentations; users arrange per-plugin blocks in `surfaces.home-layout.*` (newly installed plugins append at the end and show by default; users can hide/reorder/switch row-or-card with instant effect + Undo). Never pin home order or hard-code home row ceilings.
- **Paging, not ceilings**: `overview.read` (S03) pages until `next_cursor === null`; `event_window_days` sets recurring-event horizon (open if omitted); due entries page via `services.due.list({ cursor, page_size })` (S08); `ui.subject_context` (S06) returns full text while model consumers budget against the model window.
- **File handlers (`file_handlers`, S07)**:
  - *When to use*: Preview, import, or export matching file extensions or MIME types from the file sidebar, previews, or drop targets.
  - *Fields*: `file_handlers?: Array<{ extensions?: string[]; mime_types?: string[]; preview_view?: string; import_action?: string; export_action?: string }>`.
  - *Host behavior*: Dispatched via `dispatchFileHandler` across all installed/built-in plugins equally; Postel unknown-key tolerant while validating extension/MIME syntax and declared view/action references.
  - *Minimal JSON*: `"file_handlers": [{ "extensions": [".csv"], "mime_types": ["text/csv"], "preview_view": "table", "import_action": "dataset.import" }]`.
  - *Refusal codes*: `plugin.declaration_invalid` (malformed extension/MIME or missing referenced view/action).
- **Custom icons (`ui.icon`, S11)**:
  - *When to use*: Supply a named platform icon or a packaged SVG icon for the plugin's tab, directory card, and sidebar entry.
  - *Fields*: `ui.icon?: string | { svg_path: string }` (name from `PLUGIN_ICON_NAMES`, or package-relative `.svg` path inside the package root per `C-03`).
  - *Host behavior*: Packaged SVGs pass a strict **`C-05` allowlist sanitizer** (safe geometric SVG elements/attributes only; strips `<script>`, `on*`, `<foreignObject>`, `<iframe>`, `<object>`, `<embed>`, external `<use>`, `javascript:`/`data:` URLs, `href`/`xlink:href`, `<style>`/`@import`/`url()`) and render **exclusively** via `<img src="data:image/svg+xml;charset=utf-8,...">` (never inline untrusted SVG DOM). Unknown named icons warn at `plugin pack` and fall back to `package`.
  - *Minimal JSON*: `"ui": { "icon": { "svg_path": "assets/icon.svg" }, ... }`.
  - *Refusal codes*: `plugin.package_path_invalid` (escaping package root, `C-03`), `plugin.declaration_invalid` (unreadable/empty after `C-05` sanitization).
- **View toolbars (`ui.views[].toolbar_actions`, S11)**:
  - *When to use*: Surface plugin-specific action buttons in the workbench view header without custom chrome.
  - *Fields*: `toolbar_actions?: Array<{ id: string; label_text: string | TextRef; icon?: UiIconDeclaration; action_id?: string; event?: string }>`.
  - *Host behavior*: Workbench renders the buttons in the view header and dispatches `action_id` through `ActionService` or delivers `event` into the iframe via `host.onToolbarAction` over the `plugin-frame` bridge.
  - *Minimal JSON*: `"toolbar_actions": [{ "id": "export", "label_text": { "key": "myplugin.toolbar.export" }, "icon": "download", "event": "export-clicked" }]`.
  - *Refusal codes*: `plugin.declaration_invalid` (missing both `action_id` and `event`, duplicate `id`, or undeclared `action_id`).
- **Embeddable plugin views (`embeddable` / `ui.embedded_plugins`, `#62`)**:
  - *When to use*: Allow another plugin or workbench host surface to embed one of your views cleanly inside its own isolated `srcdoc` frame.
  - *Fields*: Provider sets `ui.views[].embeddable: true`; host plugin declares `ui.embedded_plugins` + named slots in Manifest.
  - *Host behavior*: Each embedded plugin renders in its own isolated `srcdoc` frame (never concatenating foreign plugin HTML); no per-page pane limit (`#127`, D17) — only visible frames mount.
  - *Minimal JSON*: Provider view `{ "view_id": "diff-inline", "slot": "stage", "embeddable": true, ... }`.
  - *Refusal codes*: `ui_host.plugin_denied` (self-supplied `plugin_id` or embedding a view without `embeddable: true`).
- **Public web access (`local_access` / `materials:fetch`, `#90`)**: Once the user consents at install or in settings to network reading, the plugin may read any public web page without per-site allowlist prompts; `C-04` private/intranet/metadata refusal still applies unconditionally.
- **Other `ui.views[]` metadata**: optional `deep_link_aliases`, `record_kinds` (handle via `host.onOpenRecord((req, signal) => boolean)` and highlight hits with `markRecordText` from `@molis-ai/molis-work-plugin-sdk/open-record`), `keys` (for `side` views), and `keep_alive`. Directory projections automatically expose `plugin_uuid` (`?openPlugin=<plugin_uuid>`) and `uses` (declared service blocks & permissions) so platform pages locate capability providers without naming plugins.
- **Fulfilled by existing blocks (do not add duplicate top-level keys)**: `capture` (except desktop drop wheel), `context_providers`, `scheduling`, `settings`, `acceptance`, `home.widgets`, and `ui.assets` are fulfilled by existing action roles (`intake`, `composer_source`), `services.due`, `ui.views`, `settings_entries`, and `overview_projection`. Also omit `data_export`, `search.sources`, `mainline.events_action`, `badges.query_action`, and `migration_action` (use `supersedes` + `services.predecessor` for predecessor migration).

### 4. Plugin Studio Advanced Settings

Plugin Studio's Coding Agent reads user-editable craft standards (`PluginStudioAdvancedSettings`) rendered via `renderStudioStandardsPrompt(settings, role)` into the Builder system prompt. Every standard can be toggled, adjusted, or overridden, and user `custom_instructions` take highest precedence. They are **soft guidance only** — never blocking save, build, trial, or install:

- **Code and data**: `indexes-and-pagination`, `abort-signal`, `optional-capabilities`, `state-machines` (`off` | `when-needed` | `strict`).
- **Interface and experience**: `semantic-tokens`, `dark-mode`, `narrow-panes`, `accessibility`, `own-visual-style`.
- **Language and wording**: `locales` (`current-only` | `all`), `gentle-wording`.
- **Testing in the sandbox**: `sandbox-smoke`, `core-path-tests`, `preview-self-check`.
- **Working with the platform (`platformIntegration`)**: `manifest-capabilities`, `refresh-discipline`, `pagination-and-streaming`.
- **Agent preferences**: Inherit workbench model/reasoning by default; 40 turns default.

Settings support a Studio-wide layer plus optional per-role overrides (`roles[<role_id>]`), managed exclusively by the human via `plugin_builder.settings.{get,save,reset}` (`C-05`). Studio tools (`plugin_builder.build`, `plugin_builder.sandbox.{test,preview,invoke,reset}`, `plugin_builder.package`) run inside the Isolated Test Sandbox (temporary partition DB, in-memory grants, isolated `srcdoc` preview `/studio-sandbox/<build_uuid>` without `allow-same-origin`, `C-01`/`C-09`/`C-10`/`C-11`) and never touch real project data.

<a id="ui"></a>
## UI

- `ui.icon`: Optional `string | { svg_path: string }` (named icon or `C-05`-sanitized packaged SVG rendered via `<img src="data:image/svg+xml;charset=utf-8,...">`).
- `ui.locales`: `{ default, available, text_prefix? }` loading `locales/<lang>.json` ([text-and-appearance.md](text-and-appearance.md)).
- `ui.contributions`: Contribution IDs.
- `ui.views`: `{ view_id, slot, title, contribution_id, icon, order, toolbar_actions?, accepts_objects?, record_kinds?, deep_link_aliases?, embeddable?, keys?, keep_alive? }`. Unknown icons warn at `plugin pack` time and fall back cleanly to `package` at runtime.
- **Five valid view slots**: `navigator`, `stage`, `settings`, `island`, `side` (no sixth slot; `ui.commands` is retired and rejected).
- **Workbench HTML slots**: `workbench.directory`, `workbench.main`, `workbench.overlay`, `workbench.settings`, `workbench.side`. Contribution `kind`: `primary-page` | `embedded` | `overlay` | `settings-page`.
- All framed plugin views receive `<80 KB` `molis-work-plugin-base.css` and shared micro-interaction scripts (`molisBusy`, `molisToast`, `molisAutosave`, `molisEnhanceDateInputs`, `molisCopy`, `molisReflow`, `molisStreamText`, `molisFollow`). See [molis-design-ui](../molis-design-ui/SKILL.md).

## HTTP

Declare `routes[]` (`route_id`, `method`, `path` with `:param`, optional `stream: "ndjson"`, optional `max_body_bytes` up to `MAX_ROUTE_BODY_BYTES` 96 MiB or streaming/`BlobHandle`). Host mounts routes under `/api/plugins/<plugin_uuid>/` and injects `project_id` from context; handlers forward thinly to registered actions via `bindPluginActionRoute`. Undeclared paths never reach the plugin. Mutating calls must be idempotent or merge-safe for local saves (never block single-user local saves on stale CAS; enforce explicit version/etag checks only for `C-12` multi-device sync and protected human decisions — see [continuity.md](continuity.md)).

## `actions` & `action_scenes`

- **Actions**: Define once with `defineAction` (`@molis-ai/molis-work-contracts/platform/actions`). Optional `required_scene` ties availability to an active judgment binding.
- **Scenes**: Declare trigger, `event_schema`, object kinds, accepted outputs, scope, and permissions. Different plugins may share a `scene_id@version` without collision; platform-reserved scene IDs are protected (`actions.scene_duplicate`). Fulfill `bindings`, `bind`, `consume`, and optional `prepare` / `failed`.
- Legacy `behaviors`, `function_scenes`, and `judgment_subjects` are retired. See [Host wiring](host.md#connecting-to-unified-judgment-scenes).

## MCP (External Exposure)

Include `"mcp"` in `action.audiences` — no separate MCP block or per-name switch exists. External clients receive permanent per-client grants in **Settings › External AI Tools**. Same-name tools disambiguate via short UUID suffix + name/summary. Use `scope: "project"` for partition plugins (`project_id` is `"personal"` in Personal Space and injected by the Host). `agent.mcp` controls the opposite direction (whether this plugin's own Agent can call external MCP servers).

<a id="artifacts--ports"></a>
## Artifacts & Ports

- `system.artifacts` is a platform service and surface, not an optional plugin. Syncing live drafts is separate from pinning Artifacts ([sync.md](sync.md)).
- **`artifacts.produces` / `consumes`**: Immutable user-referenceable outputs (`artifact_type_id`, `title`, optional `title_text`, `preview` via `defineArtifactPreviewAction` + `bindArtifactPreview`, optional `pin` via `defineArtifactPinAction` + `compare` via `defineArtifactCompareAction` + `bindArtifactCompare`). Support "Referenced by" via `defineArtifactReferrersAction` (`linksToArtifactVersion`) and `defineArtifactLinkSubjectsAction` (up to 200 IDs, skipping unreadable items cleanly).
- **`process_items.produces` / `consumes`**: Intermediate cross-plugin exchange data (`services.processItems.record` or port outputs) excluded from the user Artifact library, sidebar Files, and search; multiple plugins may produce the same process-item type (`listConsumable({ producer_plugin_id?, artifact_type_id? })`).
- **`copy_out: true`** (on `artifacts.produces` or `process_items.produces` only): Permits the person to copy content out of a project into Shelf via the declared document/preview action.
- **Define new types in contracts first** (`packages/contracts/src/modules/...`) before declaring `produces`.
- **`ports.inputs` / `outputs`**: Connect by Artifact/process-item type, never by producer name. Declare `optional: true` when a producer is not guaranteed; `input_groups` selects among alternative input sets. Missing bindings never prevent startup (`missing.reason` distinguishes unselected vs invalidated). Optional `default_source: { plugin_id, port }` or `default: true` group wires automatically under `UnifiedPermissionService` without overwriting manual user selections. `onUpstreamReady(inputs, context)` delivers complete valid sets only — check `context.beforeEffect()` and pass `context.signal` before updating projections; never treat restart notifications as authorization to replay external side effects.

<a id="plugin-event-bus"></a>
## Plugin Event Bus (Distinct from Judgment Scenes)

| Concept | Purpose | Mechanism |
| --- | --- | --- |
| Judgment scenes | Highlighting suggested next actions | `action_scenes` |
| Plugin event bus | Asynchronous peer notifications | Manifest `events` + `onEvent` |
| Integration Signal | External world ingestion | Connector → Feed Item |

- `events.publishes` / `subscribes` (list explicit `from_plugin_ids`, no wildcards). Exception: Host events (`HOST_EVENT_TYPES`: `host.review.settled`, `host.workspace.changed` requiring `workspace:read`, `host.assistant.work.changed`, `host.connection.changed` requiring `connections:observe`, `host.agent.continuation.ready`, all `type_version: 1`) omit `from_plugin_ids` and are non-persistent.
- Put event IDs and payload schemas in contracts (`[L5]` 16 KiB IPC event payload limit; pass Artifact refs or `BlobHandle` for larger data); never publish under `molis.` or `host.`. Cover every published event in `PluginDefinition.event_types` `validate`.
- `onEvent(event, delivery)` runs under the subscriber's own identity with `delivery.signal` and `delivery.beforeEffect()`. Delivery is serialized per `(subscriber_uuid, source_uuid)` within the same partition (never cross-partition). Interrupted in-flight handlers with unknown outcomes quarantine for explicit human retry/skip rather than auto-replaying (`C-08`/`C-09`).

<a id="agent-block"></a>
## `agent` Block

Include only when the plugin drives an Agent. Roles declare `role_id`, `name`, `execution` (`read-only` default | `text-edit` | `workspace-write`, never widened after start), `prompts`, and `host_tools`. Read-only roles (including scheduled/background runs) read project queries under `scope_default`. Prompt layers are `base` | `role` (default) | `project` (never `task`). Provide every declared prompt body (including `compaction` and `ending_review`) in `PluginDefinition.agent_prompts` and plugin-Agent skills in `agent_skills` (skills for other Agents go in top-level `methods`). `subagent_workspaces: "required"` belongs only on read-only coordinator roles; parallel writer worktrees are Host-managed (`worktree_id`). Optional `ending_review` triggers only when a writable turn explicitly claims a write with zero write tool calls.

## Integration

`kind: "integration"` uses `definePollingIntegrationPlugin` + `connection_services` + `integrations` ([integrations.md](integrations.md)).

## Current Project Settings Capabilities

Project folders follow the **two-layer model**: OS-granted folders are readable by default, and each folder linked to a project has one switch — **read-only** or **read-write** (user-added folders start read-write; tool-added start read-only). Multiple projects can share a folder, and every project has exactly one always-read-write **default working directory** (`outputs/<project_id>/` initially). Call `invoke(projectDirectoryActions.get, {})` under `scope_default` to read `{ project_id, directories, source_links, instructions, revision }`. Writing or launching a terminal in a read-only folder refuses with `projects.directory_read_only`; pages can offer `host.workspaces.add(path)` or `host.workspaces.setReadWrite(workspaceId)` (Host-confirmed, stored as `dir:write:<workspace_id>` in `UnifiedPermissionService`, while `C-03` always holds). Never pass `project_id` in business inputs. Project guidance lives in `modules/projects` (`projects.guidance.*`; see `docs/platform/PROJECT-SETTINGS.md`).

Always derive refresh events from owner commits/receipts (never infer execution from approval or historical reads).
