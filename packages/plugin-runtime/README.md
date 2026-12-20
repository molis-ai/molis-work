# Plugin installation and lifecycle

Manages plugin definitions, install identity, permission grants, startup, crash recovery, content replacement and uninstall so the Host can track the state and access rights of every installation.

Package name: `@molis-ai/molis-work-plugin-runtime`. Workspace-internal package, consumed through the repository build and Host assembly.

## Core model

- **Single UUID identity**: Every installation is keyed by `manifest.plugin_uuid` and pinned by its whole-package digest (or manifest digest when package-less). Plugins have no version numbers, no runtime signature checks and no installation rollback engine. Installing different code under a new UUID is treated as a separate plugin (optionally reading a predecessor via `supersedes`); changing content under the same UUID requires explicit confirmation (except release preinstall reconciliation).
- **Same execution cage**: Preinstalled plugins, Studio plugins and externally installed code packages run in the tiered `ExtensionHost` processes (macOS + Linux, up to 4 per `local_access` tier, A9) with `execution: "sandbox"` and lazy `srcdoc` frames. Only Host-admitted platform parts and test fixtures run in-process (`inProcess.admit` by object identity; `assertInstallIdentity` refuses all other `execution: "host"` definitions with `plugin.in_process_denied`, S-75).
- **Clean v1 storage**: Partition plugins own `<partition>/libraries/<plugin_uuid>.db` (personal space: `projects/personal/`) and `<root>/plugin-files/<plugin_uuid>/` (`owner_files`). Tables are created idempotently with `CREATE TABLE IF NOT EXISTS`; there is no platform database upgrade engine or version-check refusal. Current manifests are stored in `plugin_runtime_installs.manifest_json` (`readInstalledManifest`). SQL statements are isolated live via `nativeSqliteOwnerBoundary` (S-46).
- **Long-lived grants**: Grants and consent live in `UnifiedPermissionService` (`permission_grants` in `home/home.db`). Disabling (`stop`/`disable`) or uninstalling removes only the runtime registration, releases the activation and triggers `onRevoked` (`C-09`). Neither clears long-lived grants, file registrations or account connection bindings (Decision 70 / `SLIM-03`). Reinstalling the same UUID reuses retained data and grants; only explicit revocation, unbinding or project deletion clears them.
- **No content-structure gate on replacement**: Replacing content under the same UUID does not validate `databases.partition` table diffs (Decision 88 D11); plugins add columns when opening. If a replacement fails to start, the original private data and install state remain, the failure is reported explicitly, and enabling happens only through explicit start/enable.
- **Preinstall reconciliation (129-6 ②)**: `installPreinstalled` reconciles the release preinstall manifest into `plugin_runtime_installs` with `package_source: "release"` and `host_build` consent (respecting prior revocations). Changed release content replaces in place while preserving `install_id`, `installation_generation`, `state`, `installed_at` and retained data. Uninstalled records stay uninstalled until the person installs them again. Live permission checks always consult `UnifiedPermissionService` (`servicePermits`).

## Where to read the code

Public entry: [src/index.ts](src/index.ts). Production callers use the package name or declared subpaths, never deep imports into `src/`.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | `PluginRuntime`, executor/repository ports |
| [src/repository.ts](src/repository.ts) | Install state persistence (`plugin_runtime_installs`) |
| [src/private-storage.ts](src/private-storage.ts) | Per-install opaque KV and single-key conditional `compareAndSet` |
| [src/package-verification.ts](src/package-verification.ts) | Package structure, path, resource and manifest checks |
| [src/locale-packs.ts](src/locale-packs.ts) | `inspectPluginLocales` and lazy `pluginLocaleReader` (reusing SDK `/ui`) |
| [src/runtime-rules.ts](src/runtime-rules.ts) | Stateless manifest, identity and required-grant checks |
| [src/model-service.ts](src/model-service.ts), [src/action-scope.ts](src/action-scope.ts) | `services.model` gating, active action scope, `pluginCallSignal` and `inPluginInstance` |
| [src/background-service.ts](src/background-service.ts), [src/activation-jobs.ts](src/activation-jobs.ts) | Bounded background runs and activation-scoped `keep(job, work)` jobs |
| [src/projects.ts](src/projects.ts) | `createPluginProjectsClient` (`projects:exist`, batched checks) |
| [src/plugin-refusal-door.ts](src/plugin-refusal-door.ts) | Plugin refusal text-key allowlist and activation attribution |
| [src/lifecycle-machine.ts](src/lifecycle-machine.ts), [src/supervisor.ts](src/supervisor.ts) | `PLUGIN_LIFECYCLE_MACHINE` and dependency-layered `PluginSupervisor` |
| [src/state-machine-registry.ts](src/state-machine-registry.ts) | Read-only `system.state-machines` projection |
| [src/memory-repository.ts](src/memory-repository.ts), [src/native-executor.ts](src/native-executor.ts) | In-memory repository and direct executor for fixtures |

Assembly reference: [apps/local-host/src/plugin-development.ts](../../apps/local-host/src/plugin-development.ts).

## Local development

Run from the repository root (Node.js 24+ and pnpm):

```bash
pnpm --filter @molis-ai/molis-work-plugin-runtime typecheck
pnpm --filter @molis-ai/molis-work-plugin-runtime build
node scripts/run-tests.mjs tests/plugin-runtime-integration.test.ts tests/plugin-private-storage.test.ts
```

## Development requirements

- Owns: plugin identity, install state, grants integration, quarantine, lifecycle, content replacement, private KV, refusal door and runtime service clients.
- Does not own: Module business facts, provider protocol implementations, business databases or OS sandboxing (owned by the Host `ExtensionHost`).
- Public entry: `@molis-ai/molis-work-plugin-runtime` (`src/index.ts`, exported through `dist`, no deep imports into `src/`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk` (manifest parsing and `actionErrorResponse`).
- Invariants:
  - `resolveActionProviderId` always returns the bare `plugin_id` (`plugin_uuid`); provider registrations carry `plugin_install_id` for grant lookups.
  - `install_id` stays stable for retained private data; `installation_generation` changes on uninstall + reinstall. All runtime services (`privateStorage`, files, DBs, artifacts, ports, events, actions, models, owner files, materials, background, images, projects) must validate through `inPluginInstance` so old-generation handles are refused.
  - `owners` (`PluginOwners`) is required in production constructors (`HOST_CODE_OWNERS`) to enforce S-75 UUID/prefix reservations before any install or cleanup.
  - `PluginRuntime` checks `assertContributionMatchesManifest` in both directions (undeclared extras and unfulfilled declarations fail start). Declared `state_machines` are verified machine-by-machine via `assertStateMachines`, and `lifecycleGuarded` enforces `PLUGIN_LIFECYCLE_MACHINE` before DB writes.
  - Content-only plugins (`entrypoints: []`, `declaresOnly`) share install/disable/uninstall records but select no entrypoint and start no process; missing `requires` mark Skills unavailable rather than blocking enable.
  - `PluginSupervisor.start` starts plugins in dependency layers (`resolvePluginActivation`), running independent plugins concurrently and respecting `enabled: false` and caller staleness (`assertCurrent`).
  - `stop()` revokes the live activation's grants and registrations before returning, then runs cleanup; passing `preserve_enabled: true` keeps enabled state across clean Host shutdowns. Interrupted starts/recoveries fail as cancelled (`plugin.state_invalid`) without incrementing `recovery_count`.
  - Quarantined installs require explicit lift (restoring quarantine on startup failure). `abandonInstall(installed, earlier?)` restores an unfinished install record unless replaced or manually uninstalled (`plugin.install_replaced`).
  - Uninstall revokes the activation, persists `uninstalled`, then runs idempotent Host cleanup. Reinstall is blocked with `plugin.uninstall_cleanup_pending` while cleanup or directory release is pending, and calls `keptDataDiscarded` synchronously when private data was not retained (`retain_private_data: false`).
  - In-flight action and writable scene calls follow `beginPluginActivation`/`pluginCallSignal` (`C-09`). Activation end aborts with `actions.plugin_unavailable`; grant revocation calls `abortPluginActivationCalls` and aborts with `plugin.grant_denied`.
  - `stage_scene_metadata`, `host_plugin` and `assert_memory_sources_current` stay inside the Runtime and are stripped from mutable plugin callback views (`original_input` is cloned). `lastBegunPluginInvocation` tracks call ordering for project deletion (S-18).
  - `pluginActionProvider` and `pluginSceneHandler` wrap plugin failures through `pluginRefusalDoor`, calling `pluginMayNameTextKey(key, textPrefix)` to keep only the plugin's own prefix and shared refusal keys. Only Host-registered `platformRefusal` errors bypass stripping. `refusingActivation(error)` tags the originating activation for exit localization.
  - Router refusals use SDK `actionErrorResponse` status mapping (`actions.forbidden` 403, `actions.plugin_disabled` 403, `actions.plugin_unavailable` 503, `actions.execution_failed` 500). Internal trusted `execution` control is never constructed from HTTP input.
  - `services.model` (`createPluginModelClient`): `choices()`/`availability()` accept `model:read` or `model:invoke`; `complete()` requires a running `model:invoke`, `scheduling: "concurrent"` action scope, valid declared instructions, and `beforeEffect()` before and after inference. Omitted `max_output_tokens` uses the selected model's configured value (or provider default); omitted `timeout_ms` applies no cap (clamped only to 32-bit JS timer max). `retain_for_retry` keeps an in-memory `recheck()` handle bound to the install generation and caller; `validateResult()` re-checks live authority before commit. Explicit `selection` never falls back to default.
  - `services.background` and `keep(job, work)` (S-52): accept only declared `background.jobs` inside a checked concurrent command, `start()` window or running activation job; they bind the install's own caller (no original caller), re-check grants/activation before every write, and stop cleanly on `stopProject`, `stopProjectJobs` or `close()`. Project close/delete awaits tracked work before releasing data (D0039).
  - `services.ownerFiles` (`createPluginOwnerFilesClient`): checks read/write permission and `beforeEffect()`; writer handles invalidate on callback return, throw or async completion.
  - `services.projects` (`createPluginProjectsClient`, S-96): checks `projects:exist` and active instance before and after querying; chunks arbitrary unique ID lists into batches of `PLUGIN_PROJECTS_EXIST_LIMITS.ids` (200 per batch) rather than capping callers at 200 total, returning only booleans for requested IDs.
  - `services.connections` (S-57): provided only when a Manifest declares both `connections:use` and `connections.slots`; `connections:use` alone still loads normally.
  - `services.images` (`image-generation.ts`): verifies declaration, instance, permission and `expected_revision` before and after dispatch.
  - Settings keys are validated against Manifest and scope ownership (released on uninstall, retained on disable). Presentation declarations pass the injected catalog check before install or replacement.
  - `compareAndSet(key, expected, value)` is single-key conditional atomic write (`null` = create if absent); callers needing atomicity must refuse if absent. `bindRuntimeSyncCollection` re-checks account, instance, generation, digest, Manifest and private-storage grant on every call.
  - Publish clients bind to the activation; subscription cursors bind to `install_id` and `installation_generation`. Handlers durably mark delivering and quarantine unknown interrupted events for explicit Host retry/skip (no auto-replay). Fixed artifact inputs (`artifacts.consumes`) never fall back to latest when missing/archived.
  - `readPluginRuntimeRecords`, `inspectPluginProjectDatabase` and `inspectPluginProjectDatabaseSet` read verified structures without initializing DBs or starting plugins. Digests share SDK `canonicalJsonText(value, "null")`.
  - `inspectPluginLocales` / `pluginLocaleReader` reuse SDK `/ui` parsing without duplicating rules.
  - `provideSubjectState` enters the originating synchronous read-only scope and cannot write or start background tasks.
- Run after a change: `node scripts/run-tests.mjs tests/plugin-runtime-integration.test.ts tests/plugin-lifecycle-states.test.ts tests/plugin-model-service.test.ts tests/security-invariants-plugin-background.test.ts tests/security-invariants-plugin-callback-context.test.ts tests/security-invariants-plugin-connections.test.ts tests/security-invariants-plugin-action-delegation.test.ts`
- Related handbooks: [docs/platform/PLUGIN-PLATFORM.md](../../docs/platform/PLUGIN-PLATFORM.md), [docs/platform/PLUGIN-DEVELOPMENT.md](../../docs/platform/PLUGIN-DEVELOPMENT.md), [skills/molis-plugin-dev/host.md](../../skills/molis-plugin-dev/host.md), [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md), [docs/SSOT-MATRIX.md](../../docs/SSOT-MATRIX.md).
