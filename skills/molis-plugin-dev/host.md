# Host Wiring (Built-In Plugins in This Repository)

This guide is for repository maintainers wiring built-in plugins into Molis Work. External authors use the CLI, bundles, and public SDK directly ([installed CLI workflow](authoring.md#installed-cli-workflow)).

Declaring a Manifest alone does not mount a built-in plugin: register `src/registration.ts` (`registration` with its factory, `workbench` with its page entry) and run `node scripts/generate-plugin-registry.mjs`. Build-time HTTP exceptions are retired (`APPROVED_BUILD_TIME_EXCEPTIONS` is empty) — never add custom short-path HTTP files in `apps/local-host`.

## Automatic Memory Formation & Memory Ownership

Automatic memory formation uses `memory.learning.{enqueue,run,form}` (`contracts/services/memory`, `plugin` audience only, JSON references only — never exposed as model tools or MCP). The Host re-enters the active installation through `session.context.services.actions.invoke`, binding synchronous `assert_memory_sources_current` (intersecting prior and new checks, rejecting Promises/thenables, never serialized into payloads/jobs). All `beforeEffect`, grants, and Storage fences remain intact; interrupted `running` runs never auto-replay. A plugin's memory namespace uses its verified `plugin_uuid`, while editing existing user memories checks `asset:edit:memory:<id>` per target.

## Refresh Delivery

The trusted shell shares one authenticated `/api/events` stream across tabs. Frames and shell-rendered pages register `host.onRefresh`; the Host checks partition access on live delivery and replay. Page grants bind invalidations to the sending installation, partition, and page (the sender rereads locally with no echo; sibling pages receive matching topics; captured embedded installations can emit `{ kind, id }` references within the same partition; oversized subject lists fall back to whole-topic invalidation).

Commands default to `["self"]`; declare `"search"` on writes changing indexed rows/revisions, or `[]` to suppress refresh. `result_subject` lets the shell verify and broadcast the changed object. Failed reads keep `onRefresh` subscribed for the next notice; stopping a plugin or revoking its authority aborts in-flight refreshes (`C-09`).

## Built-In Assembly via Unified Plugin Runtime

**Uniform plugin architecture**: Official built-in, Studio-authored, and installed plugins share independent partition SQLite libraries (`WAL + synchronous=NORMAL` + lazy open), one single isolated `ExtensionHost` process (`C-02`), lazy `srcdoc` iframe rendering (visible split panes only), unique UUID identity (zero plugin versions, zero runtime signing, zero publisher trust tiers), `UnifiedPermissionService` (permanent-by-default, `scope_default` within a partition, instant `C-09` stop on manual revocation), and Opt-In `S01..S22` Manifest collaboration ([elements.md](elements.md#manifest-scenarios)). Never add private compile-time plugin registration hooks.

Package layout: `plugins/native/<id>/src/{manifest,ui,client,styles,routes,index}.ts` and `locales/{zh,en,ja}.json` (`@molis-ai/molis-work-plugin-<id>`).

### Partition Storage (`databases.partition`)

Every stateful plugin declares `databases.partition` (`version`, `schema` with `CREATE TABLE IF NOT EXISTS`, `read_permission`, `write_permission`). The platform opens `<partition root>/libraries/<plugin_uuid>.db` lazily in `WAL + synchronous=NORMAL` (Personal Space lives at `<home>/projects/personal/`; all stateful plugins use independent partition libraries). Deleting a project removes that partition's library cleanly (confirmation copy uses `databases.partition.deletion.label`). Cross-partition summaries use `overview_projection` and `person_settings` ([partitions.md](partitions.md)). Mutations run synchronously inside `transaction(caller.beforeEffect, tx => ...)` enforcing table isolation (`ATTACH` / `LOAD_EXTENSION` / foreign-table writes refused; zero arbitrary SQL/CPU SIGKILL traps). Uninstalling/reinstalling never clears `UnifiedPermissionService` grants.

### Owner Files (`services.ownerFiles`)

Declare `owner_files: { entries, read_permission, write_permission }` in the Manifest. The platform maps `<partition root>/plugin-files/<plugin_uuid>/` automatically per partition (`S-partition-isolation`). `services.ownerFiles` provides `stat` / `read` / `list` and synchronous `await write(writer => ...)` (`mkdir`, exclusive `create`/`copy`, `replace`, `replaceFileAtomic`, tree delete, strict `0o600`/`0o700` modes, rejecting symlinks/hardlinks/special nodes). Initialize default files inside `start()` if needed; atomic edits should use `replaceFileAtomic` before any `await`.

### Model & Image Services

- **Model (`services.model`)**: Declare `model:invoke` (or read-only `model:read` for `choices()` / `availability()`). Callable only inside your own concurrent (`scheduling: "concurrent"`) action declaring `model:invoke`; instructions live in `PluginDefinition.instructions`. Pass raw `images: [{ bytes, label? }]` (never paths/URLs), await `caller.beforeEffect()`, call `result.validateResult()` synchronously before committing ([`docs/platform/PROLOGUE-AI.md`](../../docs/platform/PROLOGUE-AI.md) §4).
- **Image generation (`services.imageGeneration`)**: Declare `image_generation` in Manifest; uses the person's configured service with `inspect` `revision` and `authorization_id` rechecked before save (`C-02`). Non-human plugins are strictly forbidden from creating new paid image-generation endpoints.

### Local CLI Tools, VCS & Terminal

- **Local tools (`services.localTools`)**: Declare `local_tools` (`tools`, `directories`, `custom_executables?`) and `local-tools:read` (`find()`, `isExecutable(path)`, `refresh()` — filesystem probes only, never spawning processes; test overrides via `MOLIS_WORK_LOCAL_TOOLS=off` or `MOLIS_WORK_LOCAL_TOOLS_PATH`).
- **VCS (`vcs:run` + `vcs: { programs }`) & `C-06` environment tiers**: Plugins never spawn child processes directly (`C-06`). Declare `vcs:run` (plus `vcs` for direct VCS port access); Host enforces tiered environment hygiene (`@molis-ai/molis-work-contracts/platform/local-process`; [runtime-host handbook](../../docs/horizontal/runtime-host.md)):
  - **AI / plugin / MCP credential-file boundary (`C-03`)**: `~/.ssh`, real private keys (excluding `.pub`), `id_ecdsa`/`id_dsa`, real `.env` (excluding `.env.example`), `.netrc`, and `.git-credentials` are hard-blocked for AI, plugins, and MCP; human-selected materials remain readable while still enforcing path containment and `O_NOFOLLOW`.
  - **Human interactive terminal vs. plugin/MCP spawn (`C-06`)**: User interactive terminals inherit the person's login environment (including the 6 `NPM_CONFIG_*` / `PNPM_CONFIG_NPM_PATH` and `GIT_CONFIG_GLOBAL` / `GIT_CONFIG_SYSTEM` values, which AI and plugins may never override). Plugin/VCS/MCP spawns scrub `MOLIS_WORK_*`, `*_SECRET`, dynamic-loader/override families (`LD_*`, `DYLD_*`, `NODE_OPTIONS`, `RUBYOPT`, `PERL5OPT`), and relative `PATH` entries.
- **Interactive terminal (`services.terminal`)**: Declare `terminal:run` (install-time lasting grant). Only callable inside `user`-audience commands declaring `terminal:run` (`open({ key, title?, program, subject?, directory })`, `list({ subject? })`, `close({ key })`, `shell: false`, `[L5]` spawn arg bound of 32 args, `directory` in `workspace` [requires `workspace:read`] or `owner_files`). Deactivation/revocation kills all processes started by that activation (`C-09`). Legacy `work_terminals` is retired.
- **Project existence (`services.projects.exist`)**: Declare `projects:exist` to receive `{ [id]: boolean }` for stored IDs only without listing project names.
- **Shared AI UI HTML (`services.interaction`)**: Always available (no permission required) for `questionHtml`, `cardHtml` (via SDK `actionCardView`), and `nextStepsHtml` in the request's locale.

### Background Execution & Persistent Jobs

- **Accepted background work (`services.background.start`)**: Inside a concurrent command declaring `background_job`, launch async work whose writes must check `await control.beforeEffect()` (`C-09`). Normal HTTP/MCP disconnects do not cancel accepted work; manual revocation, disable, Host shutdown, or explicit cancel stops writes cleanly.
- **Activation-scoped jobs (`services.background.keep`)**: Declare `background: { jobs: [{ job_id, reason, permissions }] }` and register inside `start()`, after a checked command commits, or from another live job. Runs under installation authority (`plugin` audience) with `control.beforeEffect()` before every write and 200ms currency checks; stops immediately on deactivation/shutdown.
- **Home & project background listings**: Declare `overview_projection.kinds: ["background_task"]` (or `"scheduled_run"`) and write rows in the same DB transaction (`molis_overview_rows` / `services.overview.join`) so Home reads without waking projects. Project task panels use `defineBackgroundTasksAction`; attach pending review refs via `agent.reviews.pending-ids`.

### Streaming Routes

Declare `scheduling: "concurrent"`, POST route with `stream: "ndjson"`, and `bindPluginActionRoute`. Emit progress via `caller.on_progress?.({ stage, progress, text_delta? })`; Host writes the terminal `result` or `error` line. Always check `beforeEffect()` before writing after waits, and clean up external work on abort.

### Required Wiring Steps for a Built-In Plugin

1. **Contracts**: Add `packages/contracts/src/modules/<id>.ts` and export `./modules/<id>` when owning domain types.
2. **Package metadata**: Set `molis-work` in `package.json` (`maturity` matching `docs/SSOT-MATRIX.md`, `capabilities`, `registration`), plus `README.md`, `tsconfig.json`, and `src/index.ts` exporting Manifest, `createXPlugin`, contribution, stylesheet, and client factory.
3. **SSOT & owners**: Add a row in `docs/SSOT-MATRIX.md`, run `node scripts/package-owners.mjs --write`, and verify with `node scripts/workspace-packages.mjs`.
4. **`src/registration.ts` & generator**: Export `registration: PluginRegistration` (exactly `manifest`, `create`, `package_name` — the package's own name — and `factory_export`) and, beside it, `workbench: BuiltinPluginWorkbench` (`project_plugin_id`, `order`, `contributions`, optional `stylesheet`, `clientFactory`, `clientMounts`: the built-in counterpart of an installed package's `client.mjs`, served only to its own `srcdoc` frame); expose `./registration` in `package.json`, and run `node scripts/generate-plugin-registry.mjs` (never hand-edit `builtin-plugins.ts`, `plugin-registry.generated.ts`, or generated workspace deps; verified by `pnpm health:check`). Namespace CSS rules under `.<id>` / `[data-<id>]` (checked by `tests/plugin-styles.test.ts`).
5. **HTTP & UI**: Declare Manifest `routes` (mounted at `/api/plugins/<plugin_uuid>/` via `bindPluginActionRoute`), `views`, `stage_data`, and `ui.locales` (`locales/{zh,en,ja}.json`). Never edit `apps/local-host/src/project-plugins.ts` or `web-request.ts`.
6. **Actions**: Define once with `defineAction` — automatically enters the shared action directory, workflows, Agents, and MCP.
7. **Verification**: Follow **T0** (`pnpm --filter ... run build` + `createIsolatedPluginHarness` unit tests) → **T1** (`pnpm build`, `affected-tests`, `health:check`, `boundary:check`, `secrets:check`) + real Chrome walkthrough ([authoring.md](authoring.md#testing)).

*Shelf note*: `modules/shelf` is a fixed in-memory platform part (`system.shelf`, `/api/platform/shelf/*`) registered in [`host-surface-list.ts`](../../apps/local-host/src/host-surface-list.ts), not a project-enabled plugin.

<a id="connecting-to-unified-judgment-scenes"></a>
## Connecting to Unified Judgment Scenes

Declare `action_scenes` with real `bindings`, `bind`, `consume`, and optional `prepare` / `failed` — never add Host whitelists or `functionAuthoringDestinations` branches ([developer handbook](../../docs/platform/PLUGIN-DEVELOPMENT.md#统一动作与消费场景)):

1. Register `ActionSceneDefinition` matching runtime handlers 1:1.
2. Trigger via same-scope `ActionSceneClient.runScene` (Host binds caller/project; platform callers pass explicit `provider_id` to avoid `actions.provider_ambiguous`).
3. In `bind`, `consume`, and `failed`, call `await caller.beforeEffect()` after async waits to enforce `C-09` cancellation/revocation fences (do not impose single-user CAS save rejections on ordinary local content edits; see [continuity.md](continuity.md)). Read-only callbacks (`bindings`, `targets`, `prepare`, `availability`, `configuration_availability`) forbid writes and metered calls.
4. Ship default rules via `ActionSceneDefinition.default_rule` (namespaced by plugin UUID; removing a plugin cleans only bindings pointing to its rules while keeping user rules and long-lived grants intact; see [`modules/judgment-rules/README.md`](../../modules/judgment-rules/README.md)).
5. Support rule-editor configuration via `configuration_permissions`, `targets(caller)` (with `expected_revision` / `null` concurrency checks), and optional `activation_permissions`. Discover scenes across candidates with `services.scenes.discoverScenesFor`.

Reference: `plugins/native/inbox/src/{scenes,scene-runtime,judgment-trigger}.ts`.

## Plugin Event Bus & Host Events

Each partition shares its event log; `PartitionPeers` (`partition-plugin-host.ts`) delivers events and port bindings across instances within the same partition (never across partitions). Put event IDs/schemas in contracts, declare `events.publishes` / `subscribes` (explicit `from_plugin_ids`), validate via `PluginDefinition.event_types`, and handle in `onEvent(event, delivery)` with `delivery.beforeEffect()`.

Host-emitted non-persistent events (`HOST_EVENT_TYPES`, `type_version: 1`, omit `from_plugin_ids`, `event.source_plugin_id === "host"` — never append `@1` to `event_type_id` or `refresh.triggers`):
- `host.review.settled` (delivered to the initiating installation only; `correlation_id === review_id`).
- `host.assistant.work.changed` (`{ work_id, subject }`, delivered to the owning installation in that partition).
- `host.workspace.changed` (`{ workspace_id, cause }`, requires `workspace:read`, broadcast to subscribers in the project).
- `host.connection.changed` (`{ connection_id }`, requires `connections:observe`, broadcast to active installations in the project).
- `host.agent.continuation.ready` (`{ runtime_id, session_id, request_key, wait_id }`, delivered to the session-owning installation).

UI tab selection (`molis-work:select-item`) is a separate DOM notification; emit bubbling `molis-work:item-unreadable` (`{ itemId }`) and show `host.readRefusal(status, code)` (or deleted notice) when an item cannot be read.

<a id="inbox-to-pages-host-composition"></a>
## Inbox-to-Pages Host Composition

Inbox routes `GET/POST /api/plugins/<plugin_uuid>/pages` through Manifest `routes` (`request_id`, `entry_keys` built with `attentionEntryKey` / parsed with `attentionEntryOfKey`, `title`, `instructions`), resolving Feed content via Attention and calling `generatePagesFromMaterials` (Pages owns snapshot, receipt, and document). `POST /api/assistant/plan` produces reviewable plans using `hostCompleteText` and invokes existing public actions on confirm ([spec](../../specs/archive/feed-inbox-pages-loop/spec.md)).

## Lifecycle Edge Cases (`app` Runtime)

- `start(context)` must fulfill every declared view, route, action, event subscription, and port input (missing or extra entries fail startup for that plugin alone).
- **`stop` timeout**: Host waits up to 2 seconds for in-process async `stop()` hooks, then releases services cleanly without consuming crash-recovery quota (`plugin_stop_timeout`). Always clear timers/listeners at the start of `stop()`.
- **Post-stop calls**: Once `stop()` begins, active handlers calling services receive refusal errors; leaked timers/listeners calling services after `stop()` returns are ignored safely (returning `undefined` / never-settling Promise, logged once as `stopped_service_call`).
- **Route scoping**: Routes run inside an action scope; deactivation answers pending routes with `403` (`actions.forbidden`) and cancels NDJSON streams (`actions.cancelled`). Throwing structured `ActionError` maps automatically to HTTP status + error body.

## Official Integrations (`plugins/official-integrations/catalog`)

All official integrations live in one package (`plugins/official-integrations/catalog`: `src/services/<id>/`, `providers/<id>/locales/`, `src/drivers.ts`), declaring code-only Manifests (`connection_services`, `integrations`) and using `network:*` / `secret:*` ([integrations.md](integrations.md)).

## Cross-Plugin Services, Materials, Connections & Returns

- **Workflow content handoff**: Register list/read/intake/blank-create via `defineWorkflowContentActions` / `bindWorkflowContentHandlers` (`(PageRequest, caller) => Page<WorkflowStartItem>`, `workflowStartPage`), and report capability usage via `defineActionUsagesAction`.
- **Async commits (`C-09` vs. local saves)**: Concurrent actions read snapshot → await → `await caller.beforeEffect()` → commit. `beforeEffect()` enforces `C-09` cancellation and revocation stop-writes — never turn it into a blanket single-user CAS rejection on local edits (use 3-way merge / side-by-side preservation per [continuity.md](continuity.md); reserve strict revision/fingerprint checks for multi-device sync `C-12` and protected human decisions). Nested calls use `retainActionAuthority(caller, ownDefinition, caller.beforeEffect)`.
- **Materials (`services.materials`)**: Declare `materials:read` (`extract`, `readDocuments`, `imageTextAvailable`), `materials:fetch` (`readSource(url, { allowedDomains? })` — exact lowercase domains; once the user grants network reading, plugins may read any public web page without per-site allowlist prompts while `C-04` blocks private/intranet/metadata destinations, `#90`), `materials:fetch_local` (`readLocalPage`), or `materials:original` (`claimOriginal` / `readOriginal` / `releaseOriginal`). Use SDK `decodeMaterialUpload` for uploads. For human-pasted intranet URLs, collect via `host.pickMaterialText()` with `x-molis-work-pasted-field` so only that direct call may read private destinations; AI/plugin self-calls stay on the public-address policy (`C-04`). Check `coverage` and `truncated`; ZIP/DOCX decompression enforces `[L5]` archive expansion DoS bounds.
- **Same-partition cross-plugin calls**: `services.actions.directory` / `services.actions.invoke` evaluate through `UnifiedPermissionService.check()` (`scope_default` for normal reads/local writes; strict `C-01..C-12` floors; **external private-account Feed items require an explicit Feed read permission declaration rather than `scope_default`**; `workflow` callers currently blocked from `external_send`/`destructive` until per-step workflow approval ships). Cross-partition reads use `overview_projection` + `overview.read` (legacy `project_reach` is retired). Self-invocations preserve the outer caller's audience.
- **`placement_relation` ("Attach to…")**: Define `list` (with `target: { kind, noun, noun_text? }`), `bind`, `release`, `candidates`, `create` via `definePlacementRelationAction` (reference `plugins/native/goals/src/attach-actions.ts`, `examples/plugin-sample`). Background task `serves` uses `defineTaskServesAction`.
- **No `plugin_id` in `UiContributionDeclaration`**: Platform stamps owning `plugin_uuid` automatically; self-supplied `plugin_id` is refused (`ui_host.plugin_denied`).
- **User-owned service accounts (`services.connections`)**: Declare `connections:use` + `connections.slots` (referencing `service_id` values declared by installed integration Manifests' `connection_services[]`, optional `binding: "per_record"`), call `context.services.connections.request(slot_id, { url, method?, headers?, body? })` (never set `Authorization`/`Cookie` headers; redirects stay on registered origins). When unbound, call `host.connectionNeed(place, target, { signal })` to display the inline connection card outside your iframe; on `connected`, automatically execute the user's pending step once with the same idempotency key.
- **Model settings round-trip (`host.returns`)**: Call `host.returns.go({ kind: "model" }, carry, { signal })` (carrying only IDs/keys within `UI_RETURN_CARRY_LIMITS`, never body text or secrets; save drafts in `host.drafts` first) and `host.returns.arrived()` after reload. Prompt resumption via `renderResumePrompt` — never auto-run after returning from a generic settings button.
- **Due reminders, background Agents & notifications**: Register due wakeups via `services.due.register({ entry_key, due_at })` (paged via `services.due.list({ cursor, page_size })`) and implement `PluginDefinition.onDue(entries, context)` to handle deliveries (see [partitions.md](partitions.md#overview-projection--due-reminders); legacy `services.scheduler.join` / `background.wakeups` are retired, and missed runs while offline are not backfilled per D14). Run declared roles via `services.agents.run`, and queue notifications via `services.notifications.deliver(tx, input)` (`settle()` after commit). All payloads, result fields, choices, and events keep full owner-chosen sizes within L5 physical bounds.
