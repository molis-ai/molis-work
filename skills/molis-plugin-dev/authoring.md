# SDK, CLI, Storage & Isolated Testing

This guide covers the public author SDK, installed CLI workflow, packaging/installation, lifecycle/permissions, and physically isolated testing. [Installed CLI workflow](#installed-cli-workflow) · [Minimal 3-locale example](text-and-appearance.md#minimal-complete-example)

For built-in plugins inside this repository, also read [Host wiring](host.md) and the [repository developer handbook](../../docs/platform/PLUGIN-DEVELOPMENT.md).

## Public SDK

External plugin authors install only two public packages: `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk` (version `0.0.0` in source; pack both tarballs from the same build).

```ts
import { definePlugin, definePollingIntegrationPlugin } from "@molis-ai/molis-work-plugin-sdk";
```

`definePlugin` validates and freezes the Manifest. `start(context)` returns a `PluginContribution`:

- `integration` → `kind: "integration"` + `bind(binding)` returning `{ connector_driver, signal_adapter }` (provided by `definePollingIntegrationPlugin`)
- `app` → `kind: "app"` fulfilling every declared view, route, and action (missing handlers fail startup), plus `onEvent` if subscribed and `onUpstreamReady` / `onUpstreamUnavailable` if ports are declared

`PluginStartContext` exposes `requireGrant(permission)` and Host `services`:

| Service | Availability | Behavior |
| --- | --- | --- |
| `storage` | Enabled plugins in a space | `get` / `set` / `delete` and optional `compareAndSet` (refuse when CAS is needed and unavailable — never fake CAS with `get`+`set`). Checks `service:storage:private` on `UnifiedPermissionService` on each call |
| `artifacts` | Real project executors (not Home) | `publish` pins an immutable version with `origin` (`{ kind: "pinned", subject, revision }` or `{ kind: "imported", file_name }`), `title`, truthful `media_type`, and optional `trace`; `read` by id+version; `listConsumable()` lists summaries (Artifacts first, process items second) tagged with producer UUID and filterable by `{ producer_plugin_id }` or `{ artifact_type_id }`. Partition-DB plugins can also use `join(transaction, writer => ...)` to commit Artifact pins atomically with their own SQLite transaction (requires concurrent action + `artifact:write`) |
| `processItems` | Real project executors | `record` stores intermediate items (kept out of the user Artifact library); `head` / `readOwn` verify producer UUID + personal owner for recovery; reading requires `artifact:read` |
| `ui` | While active | Register/unregister declared UI contributions and call `invalidate(target?)` to notify views or aggregate slices (no-op with no receiver; revoked immediately on deactivation). [Refresh and invalidation](elements.md#1-refresh-and-invalidation) |
| `events` | When `publishes` is declared | `publish({ event_type_id, type_version, payload })` |
| `inputs` / `outputs` | When `ports` are declared | Read input bindings and `selectedGroup`; `outputs` provides `publish`, `invalidate` (marks port output stale — use `services.ui.invalidate` / `host.invalidate` for surface refresh), and `retain`. Host supplies `scope_key` |
| `actions` | Always | Discover and invoke public actions of enabled plugins and platform services in the same partition (`scope_default` outside `C-01..C-12`); HTTP routes forward thinly via `bindPluginActionRoute` |
| `capabilities` | Always | Directly `invoke` enabled capabilities in the same partition (no `capabilities.consumes` allowlist) |

**Trusted identity & principal**: Read actor, project, and installation identity strictly from `ActionCallContext`, never from business input. `audit_actor_id` records authorship for `authorship: "session"` actions (never used for authorization, never overridable from JSON). `ActionCallContext.principal` is Host-issued and read-only; check whether a human triggered the call directly with `isDirectHuman` — never branch on raw `principal.kind` or synthesize contexts yourself.

Plugins never touch raw SQLite paths or foreign stores. Missing permissions, stopped contexts, and undeclared types/views are refused by their owners.

Declare the platform surfaces your plugin contributes to (`S01..S22`), opt into refresh triggers and a unified `refresh` action, and control your own timing and page sizes via cursor pagination, streaming, or `BlobHandle` ([Manifest scenarios](elements.md#manifest-scenarios)).

`PluginDefinition` also carries `event_types`, `agent_prompts`, `agent_skills`, `instructions`, and `methods`. Every prompt declared in Manifest `agent.prompts` must have a body in `agent_prompts` matching `prompt_id` (missing bodies fail startup with `agent_definitions.invalid`; built-in and external plugins share the exact same registration path in the single ExtensionHost, see [agent block](elements.md#agent-block)). Declare opt-in durable state machines via `@molis-ai/molis-work-plugin-sdk/state-machine` ([state-machine.md](state-machine.md)).

### Check refresh declarations during development

Use `manifestAdvisories(authoredManifest, files?)` from `@molis-ai/molis-work-plugin-sdk`. Pass the JSON object read from `manifest.json`, or the result of `parsePluginPackageManifest`, to preserve exact locations of unknown topics (`parsePluginManifest` returns the effective topics the Host will use). Supply an optional `ReadonlyMap<string, string>` of package-relative paths to source text to enable code checks too.

Each advisory returns a stable `code`, `file`, `path`, and localized `message`. Studio surfaces them in build `warnings`, and shared CLI check/pack functions accept a callback for the same list. Advisories are strictly informational and never block packaging, trial, or installation. [Refresh rules](elements.md#1-refresh-and-invalidation)

## CLI Workflow

`molis-work plugin create` scaffolds a sample plugin with a fresh UUID, private counter, Artifact output, UI, and `locales/{en,zh,ja}.json`. Throw structured `ActionError(code, kind, details)` for business failures; the Host translates them into calm localized copy while keeping technical detail in diagnostics.

<a id="installed-cli-workflow"></a>
### Installed CLI workflow

Requires Node `24.15.x`. Point `molis_cli` at `$HOME/.molis-work/bin/molis-work` (or `node_modules/.bin/molis-work`). Pack the two public packages from the unpacked product archive into a temporary directory:

```bash
molis_cli="$HOME/.molis-work/bin/molis-work"
plugin_dev_dir="$(mktemp -d)"
contracts_tgz="$plugin_dev_dir/$(npm pack ./node_modules/@molis-ai/molis-work-contracts --silent --offline --ignore-scripts --pack-destination "$plugin_dev_dir")"
plugin_sdk_tgz="$plugin_dev_dir/$(npm pack ./node_modules/@molis-ai/molis-work-plugin-sdk --silent --offline --ignore-scripts --pack-destination "$plugin_dev_dir")"
```

Create a sample plugin in a new or empty directory (`--name` sets the display name) and run `dev` against a disposable Home:

```bash
"$molis_cli" plugin create "$plugin_dev_dir/sample"
npm --prefix "$plugin_dev_dir/sample" install --offline --ignore-scripts --no-audit --no-fund \
  "$contracts_tgz" "$plugin_sdk_tgz"
MOLIS_WORK_HOME="$plugin_dev_dir/home" MOLIS_WORK_SECRET_BACKEND=file \
  "$molis_cli" plugin dev "$plugin_dev_dir/sample" --locale zh
```

If your plugin imports `@molis-ai/molis-work-plugin-sdk/rich-text`, also install its three optional peers (`micromark`, `micromark-extension-gfm`, `sanitize-html`).

`dev` installs, starts, polls once, renders registered UI, and cleanly unloads inside an isolated dev Host (never touching the user's real Home). Exit code `0` verifies startup and poll — not browser interaction. Pass `--state <dir>` (empty or already containing `.molis-work-plugin-development.json`) to retain dev data across runs. Installed packages run in the isolated `ExtensionHost` process (`C-02`).

### Building from the source tree

```bash
pnpm build
plugin_packages_dir="$(mktemp -d)"
pnpm --dir packages/contracts pack --pack-destination "$plugin_packages_dir"
pnpm --dir packages/plugin-sdk pack --pack-destination "$plugin_packages_dir"
```

Run the same commands substituting `node dist/cli/main.js` for `"$molis_cli"`. The standalone `molis-work-plugin` tool provides `create` and `pack` without the resident Host. [Full source-tree CLI reference](../../docs/platform/PLUGIN-DEVELOPMENT.md#创建和运行)

<a id="package-and-install"></a>
## Package and install

Run `molis-work plugin pack <source-directory> [<bundle.json>]` to check and bundle the manifest, built entry point, optional client, declared locales, and method files. There is no separate `validate` command: `pack` checks Manifest, files, and declarations and writes nothing on failure. It excludes `node_modules`, rejects unsafe paths and symbolic links, and accepts packages up to 64 MiB.

Packages have **no version number and no cryptographic signature**. Keep the same `plugin_uuid` when replacing content: the Host compares full package digests — identical bytes reuse the install; changed bytes ask the person to confirm replacement once. Same-UUID replacement does **not** lock `databases.partition` schema (Decision 88 / Ruling 28 D11): plugins add any incremental columns/tables themselves when opened, while breaking upgrades may still ship as a new plugin with a new UUID (`supersedes`).

The package provides its author display label in `publisher.publisher_id` (replacement reviews display both old and new labels if changed, show existing data/permissions/connected accounts taken over, and offer an uninstall-first option). Install confirmation cards show exactly **three source states** — **Created by you**, **Built into Molis Work**, or **Installed from package** — while the package's self-reported author label stays secondary metadata and is never promoted into a trust badge (only the application's bundled catalog attaches an official badge). Pages never hardcode business or display ceiling numbers — always read single-source constants exported by `@molis-ai/molis-work-contracts`.

```bash
"$molis_cli" plugin pack "$plugin_dev_dir/sample" "$plugin_dev_dir/sample.bundle.json"
"$molis_cli" plugin install "$plugin_dev_dir/sample.bundle.json"
```

`install` accepts a bundle or source directory and installs in one step through the resident Host (defaulting to Personal Space at `<home>/projects/personal/` when no project ID is given; external code packages are allowed in Personal Space with an explicit install warning that the plugin runs across all projects). Skills-only packs (`pack-content.json` + `skills/`) use the same `pack` command. [Package methods](#package-methods) · [Package format](../../docs/platform/PLUGIN-DEVELOPMENT.md#插件包格式与安装)

## Lifecycle, Permanent Grants & Versionless Replacement

- **States & fault isolation**: `installed` → `running` / `disabled` / `crashed` / `quarantined` / `uninstalled`. All plugins run in the single isolated ExtensionHost (secrets, DBs, and grants stay in `local-host`, `C-02`); one plugin failing never disables another or overwrites user prompts.
- **Uninstall and reinstall NEVER clear long-lived grants**: Uninstalling keeps published Artifacts/Signals and **never deletes `UnifiedPermissionService` grants**, even when clearing business data. Grants key by stable plugin UUID and remain permanent across restarts, upgrades, branch changes, and reinstalls until `once` expires or the person manually revokes them (`C-09`, stopping writes immediately). Consents left by uninstalled plugins appear under **Settings › Permissions & Grants** for one-click revocation.
- **Data retention**: Kept partition data belongs to the plugin UUID; reinstalling the same UUID takes over kept data unless the person cleared data during uninstall.

### Pre-Publish Checklist (Hard Floors vs Non-Interference Guidance)

- **Hard security floors (blocking)**: Secret isolation (`C-02`), path containment (`C-03`), SSRF (`C-04`), no npm lifecycle scripts, single ExtensionHost + `srcdoc` + partition DB isolation (`C-10`), and clean load/start/stop.
- **Development guidance (non-blocking)**: Choose the Manifest integrations and refresh policies your plugin needs, page lists, stream large payloads, let CSS clip visual overflow, honor `AbortSignal`, and check indexes, locales, and undoable edits. Plugin Studio surfaces these preferences as editable **Advanced Settings** and build `warnings`. [Studio Advanced Settings](elements.md#4-plugin-studio-advanced-settings)

<a id="testing"></a>
## Testing

Every test targets a real contract, transition, or failure mode. Monorepo plugin and module tests follow **Physical Isolation** and the **T0 / T1 / T2** cadence ([PARALLEL-DEVELOPMENT.md](../../docs/system/PARALLEL-DEVELOPMENT.md)):

### Physical Isolation (`createIsolatedPluginHarness`)

1. **Default to `createIsolatedPluginHarness`** from `@molis-ai/molis-work-test-kit` for single-plugin unit tests (`<5 ms` in-memory startup, **zero unrelated built-in plugins mounted**; calling an unmounted plugin throws `IsolatedHostBoundaryError` with `ISOLATED_HOST_CROSS_PLUGIN_DENIED`):

```ts
import assert from "node:assert/strict";
import { createIsolatedPluginHarness, IsolatedHostBoundaryError } from "@molis-ai/molis-work-test-kit";

const harness = createIsolatedPluginHarness({
  plugins: [
    {
      id: "plugin-alpha",
      actions: [alphaCreateView],
      invoke: async (_ref, input, _caller, runtime) => {
        runtime.storage.set("item-1", input);
        runtime.emit("alpha.created", { id: "item-1" });
        return { id: "item-1" };
      },
    },
  ],
  stubs: [{ view: clockNowView, invoke: () => "2026-12-06T00:00:00Z" }],
});

const created = await harness.boundActions.invoke({ capability_id: "alpha.items.create" }, { title: "Demo" });
await assert.rejects(
  () => harness.boundActions.invoke({ capability_id: "beta.items.list" }, {}),
  (error: unknown) => error instanceof IsolatedHostBoundaryError && error.code === "ISOLATED_HOST_CROSS_PLUGIN_DENIED",
);
harness.reset();
```

2. **Never boot full `local-host` + 20 built-in plugins for single-plugin unit tests**: Reserve full Host startup for genuine cross-plugin integration tests and golden-path Chrome E2Es.
3. **No brittle cross-plugin or white-box assertions**: Never assert another plugin's existence, total built-in plugin counts, exact sidebar counts, hard-coded localized text literals, or private CSS/DOM structure. Golden E2Es target `data-testid` / ARIA roles with zero fixed `sleep ≥ 500ms`.
4. **Boy Scout migration & anti-slippage line**: When editing a legacy plugin, migrate its heavy full-host unit tests onto `createIsolatedPluginHarness` and remove duplicates; fix or delete triggered white-box brittle tests instead of hacking production code — **never weaken or remove `C-01..C-12` refusal assertions or public contract assertions**, and document every edited/removed brittle test in the PR description.

### T0 / T1 / T2 Cadence

- **T0 (coding loop, 2–10 s, bypasses global slot)**: `pnpm --filter @molis-ai/molis-work-plugin-<id> run build` (or `tsc --noEmit`) + single-file `node --import tsx --test <file>` (or 1–3 explicit non-browser files via `run-tests.mjs`).
- **T1 (once before PR handoff)**: `pnpm build`, `node scripts/affected-tests.mjs --run`, `pnpm health:check`, `pnpm boundary:check`, `pnpm secrets:check`, `pnpm dev:efficiency --hours 24`.
- **T2 (`full-suite`, CI only)**: Nightly `main`, stage gates, and core engine swaps (`packages/storage`, `packages/kernel`, `@prologue/sdk`) — never run locally or on routine plugin PRs.

| Path | Covers |
| --- | --- |
| `tests/<plugin>-*.test.ts` | Isolated plugin unit tests (`createIsolatedPluginHarness`) + route/UI/MCP checks |
| `tests/plugin-sample.e2e.test.ts` | CLI create, SDK tarballs, isolated poll, permissions, directory boundaries |
| `tests/plugin-package.test.ts` | Bundle structure and path-traversal refusal |
| `tests/plugin-declarative-mounting.test.ts` | Declarative mounting & island contract |
| `tests/creative-tools-plugins.test.ts` | Market category declaration contract |
| `tests/uninstall.test.ts` | Partition library (`libraries/<plugin_uuid>.db`) cleanup |
| `tests/list-silent-refresh.test.ts` | List factory / silent refresh behavior |
| `node scripts/workspace-packages.mjs` | Package names, dependencies, contracts exports, README/tsconfig |

<a id="package-methods"></a>
## Package Text Assets & Extended Declarations

Package roles live in Manifest `agent` (`roles`, `prompts`, `subagents`) using the exact same parser as built-in plugins. Every prompt in `agent.prompts` requires a **single-source English Markdown file** `prompts/<prompt_id>.md` as UTF-8 text with no platform length ceiling (reply language is injected once by the Host; never split prompts into per-language files; undeclared prompt files are refused). `methods` require `skill_id`, `description`, `applies_to`, and versionless `skills/<skill_id>/SKILL.md` (`tools` narrows role capabilities). Pure text declarations never grant execution, directory, or tool authority; user prompt overrides persist separately and take effect immediately.

### Adding Judgments, Reviews & Searchable Artifacts to Any Package

Built-in, Studio-authored, and installed plugins share identical UUID identity, ExtensionHost execution, and `UnifiedPermissionService` grants:

- **Sources & partition instances**: Plugins enable per partition (`personal` or any project) with optional `databases.partition`. Sources live on `kind: "integration"` packages (`integrations`, `connection_services`, source presentation). Disabling a project removes only that project's pages/actions; uninstall removes all instances while keeping long-lived grants. [Equal-standing sample test](../../tests/plugin-sample-equal-standing.test.ts)
- **Functions judgments**: Declare `scenes` (local `id`, title, purpose, trigger, guidance, object type, finite choices) and invoke `context.services.scenes` directly under `scope_default`.
- **Assistant review cards**: Declare `agent_scenario` (name, guidance, tools pointing to operations) and optional `review` metadata on commands. Assistant discovers capabilities via the unified catalog (receiving all same-name candidates to disambiguate); grants default to permanent unless `once` or manually revoked (`C-09`).
- **Searchable Artifacts**: Declare `artifact_types` (`title`, `preview`, `searchable_fields`), publish via `context.services.artifacts.publish`, and route preview by plugin UUID.
- **Image generation providers**: Declare four operations with `action_protocol: { kind: "image_generation", role }` (`services.list`, `generate`, `generations.get`, `image.read`) following `IMAGE_GENERATION_SCHEMAS`. [Four-role contract](../../packages/contracts/src/platform/plugin-role-protocols.ts)

### Public Execution & Paging Helpers

Import execution lifetime and declaration helpers from `@molis-ai/molis-work-plugin-sdk/execution` (same implementation as the root export). For paged subject reads, use `subjectContextPage(snapshot, request, caller)`: page sizes count Unicode code points, and callers pass the opaque continuation back to the same authorized reader at the same revision.
