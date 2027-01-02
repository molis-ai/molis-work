# CLI and development

## Home backup and restore

`molis-work home snapshot --to /absolute/path/new-directory [--home /original/Home] [--json]` copies the whole Home. If `--home` is omitted, the product's normal Home resolution applies. `--to` is required. The target must not exist yet, its parent must already exist, and the target and the Home must not contain each other. Repeated, unknown or valueless arguments are refused outright. On success, stdout is JSON (without `--json`, a path and counts). On failure, the command writes the error only to stderr and exits 1.

While the Host is running, the backup goes through the Host online (the `home.snapshot` action of the resident Host's internal gateway `POST /api/internal/action-service`), so the service need not be stopped first. When the Host is not running, the command takes the Home write lock and copies offline. SQLite files are copied with the SQLite online backup (including the committed WAL). Other files are APFS-cloned (copy-on-write) and SHA-256 hashed. A file that changes during the copy is retried first, and refused if it still changes (`host.home_snapshot.changed`). Only these are not copied, and stay in place on restore: credentials that must not enter a snapshot (keys, MCP client credentials, control tokens, browser sign-in state and the like); what can be regenerated or reinstalled (logs, program files and install records); the device's sync state and the project default location `outputs/`; and the restore's own locks and logs. For the item-by-item list see [HOME-DATA section 7](system/HOME-DATA.md#7-backup-hot-backup-and-restore-of-the-whole-home). Locks, SQLite sidecars, caches and `node_modules` are skipped outright. If the assistant's run records are being written while the Host runs, the snapshot is taken again, and refused if it cannot catch a quiet moment after several tries. Because keys are not in the backup, the backup is not a key backup; keep the keys separately.

The output directory holds `manifest.json` (`home_directory`, `space_id`, `created_at`, and for each entry `{path, kind, mode, size, sha256, sqlite}`) and `data/`. It is staged first in `.molis-home-snapshot-<uuid>` beside the target, and renamed into place when everything is done. If the target already exists, the command refuses and never overwrites. There is no retention period or automatic cleanup for backups, and no `snapshots.json`.

`molis-work home restore --from /backup-directory [--home /original/Home] [--json]` runs offline only. It must take the Home write lock, and it refuses while the Host is running (quit the App and stop the service and other writing processes first). A restore first checks that the manifest's `home_directory` equals the Home's real path and that `space_id` matches (moving to another machine or path is an import, not a restore). It also checks that every path is strictly relative and contains no links, that hashes and sizes match, and that the sealed credentials authenticate with this Home's current keys. If any check fails, it refuses before the Home is changed. After the checks pass, it stages the copy inside the Home (`.molis-home-restore-stage-<id>`), then swaps unit by unit (a directory that holds preserved items is swapped child by child). The original contents that were swapped out go into `<Home>/restore-originals-<op>`, and are not deleted automatically. `molis-work home originals` lists each one with its size, and `molis-work home originals --remove <name>` removes one of them. There is no rollback command. If a restore did not finish, check the Home's state first and then run `home restore` again.

A restore swaps the snapshot back in (user ruling, 2026-12-01). Everything added, changed, deleted or revoked after the snapshot (memory deletions and disablings, cleared candidates, revoked and newly given grants, archiving) returns to how it was at the snapshot: deleted memories come back, revoked grants come back, and grants given and content added later disappear. Syncing across devices and merging the changes of both sides belong to a later server sync. The Home of a signed-in account (`spaces/<id>/`) is backed up and swapped back the same way. Service connections and the sign-in credentials saved in them (sealed) also come back with the snapshot, and before the restore they are authenticated with this Home's current keys. The only exceptions: files in the project default location (`outputs/`) and sync progress are not affected by a restore; keys and credentials that must not enter a snapshot, the browser's current sign-in state, and regenerable program files stay in place. The command prints these before it starts. A Runtime connected only after the snapshot has its credentials moved into this restore's original contents, and must be connected again. Browser sign-in state is not in the backup; sign in again after a restore. If the system does not accept the original bookmark, the person must pick the folder again. A restore does not go online to reinstall, and creates no replacement install or replacement key. Before 1.0 no old development Home is kept: when it is not compatible, wipe it and rebuild it cleanly.

## Installer ownership during development

`pnpm build` first calls `workspace:build`. It cleans and rebuilds, in dependency order, the workspace packages whose inputs or outputs changed, and skips packages whose build records are still valid. After that it regenerates the root entry points, the PTY bundle and the install build fingerprint. Deleting or moving source files rebuilds the owning package and the packages that depend on it, so stale JS does not stay in the npm/DMG artifacts. With no build records, every package is built. To force a complete rebuild, use `pnpm build:clean`. It cleans only generated directories, not node_modules or user data. For the incremental rules and the machine slot see [Parallel development §5](system/PARALLEL-DEVELOPMENT.md#5-builds-tests-and-the-machine-slot). The stable bin launcher of the Plugin CLI exists with the source, so after a clean `pnpm install --frozen-lockfile` and a build, `pnpm exec molis-work-plugin --help` works. The package boundary scan covers JavaScript/TypeScript calls in src, tooling and bin.

Desktop release scripts belong to `apps/desktop/tooling/`, and the root `pnpm desktop:*` commands are unchanged. They call `hostInstaller.runtimePayload` (exported by Local Host) to produce a self-contained directory, and do not run npm install again on a workspace:* manifest in an isolated resource directory. A failure does not overwrite existing resources. Vendor provenance, the SBOM and licenses are kept with the payload and with the Home install.

The implementation of Home install, Runtime integration, the resident Web service and uninstall is unified in [`horizontal/installer`](../horizontal/installer/README.md), and callers use it through `hostInstaller`, which the public entry `@molis-ai/molis-work-app-local-host` exports. The old `src/install/` is removed. Do not copy the preview, confirmation, ownership, rollback and cleanup rules into the CLI or Web.

`hostInstaller.installHome` must receive an explicit `sourceDirectory`. Only the product-root CLI fills in a default from its own entry location, so running it from another working directory without `--source` still installs the same product. The uninstaller must be injected with `UninstallProjectAccess`; `apps/local-host/src/web-runtime-settings.ts` assembles the read-only connection and the existing Demo deletion. The public check of Projects supplies the catalog facts, and the preview does not migrate databases.

After changing workspace sources you must rebuild. At the end, `pnpm build` calls Local Host's build-record function through `apps/local-host/tooling/write-build-manifest.mjs`, covering root sources, workspace package sources and configuration, and build scripts. Do not generate the record on its own to hide an old build. When you add a workspace level, update the package discovery range and the build list of the installer fingerprint at the same time. The targeted regressions are `tests/install.test.ts`, `tests/service.test.ts`, `tests/uninstall.test.ts` and `tests/uninstall-catalog.test.ts`; real Web/Desktop calls are covered by the matching integration tests. The full DV4 release acceptance is not finished, so these regressions cannot be taken as proof that it can be released.

## macOS build runtime

On macOS, the Command Line Tools on the machine can carry a `swift-package` and BuildServerProtocol framework of mismatched versions, and the default macOS 27 SDK does not match Swift 6.3.3. Use the complete toolchain from the official Swift 6.3.3 release package together with the installed macOS 26.5 SDK. With that, Foundation/AppKit compilation, SwiftPM and the whole Work build pass, without bypassing the native helper build and without changing the system xcode-select.

The machine's isolated toolchain is stored in the ignored `node_modules/.cache/toolchains/` of the main checkout, with an activation script and a provenance record. In every new build shell, run first:

```sh
source /path/to/molis-work/node_modules/.cache/toolchains/activate-work-build-env.sh
pnpm build
```

A Node built by Homebrew depends on an external `libnode.*.dylib`, which the plugins' existing Seatbelt sandbox rules reject. The repository now strictly pins the official standalone **Node `24.15.x`** release (consistent with `.nvmrc` `24.15.0`, the root `package.json` `engines.node: ">=24.15.0 <24.16.0"` and the built-in SQLite `3.51.3`; on any other Node version every plugin SQL statement on project databases is refused, see "Release artifact verification" below). Use the official standalone Node `24.15.x` package together with the complete Swift toolchain. Do not enable the old Node 26.x or the dynamically linked Homebrew Node. The combined activation script selects this Node `24.15.x` and the Swift toolchain together, and the provenance record is kept in the same toolchain cache.

The script only sets PATH, SDKROOT and the toolchain paths for that shell. Other machines do not depend on this absolute path; they need a consistent complete Swift toolchain and a matching SDK. The current source is the official Swift `swift-6.3.3-RELEASE-osx.pkg`, SHA-256 `ee82e57774d6650f94aa06302435d6f44a055b9411698db8ecb85d9a3bcc91d0`, and its Swift Open Source signature (V9AUD2URP3) and Apple notarization both verify.

## Current Goals, parent Goals and dependencies

Current work is represented by event state, and the public read is `goals.state.read`. A parent Goal is judged complete against its own current agreement, reports, requirements and applicable blockers; the number of child Goals is not proof of completion. An unfinished dependency affects formal completion, but does not forbid recording ordinary notes or partial results.

Structural impact and graph validity are computed by the Goals Module's planning graph. Current candidates read the event `work_status` and do not read the old leaf classification. A relation change is handled through the current finite Goal Tree proposal and a protected user decision. It no longer produces a clarifier Claim, a Draft Dialogue or an old action token. For regressions see `tests/goal-tree-event-flow.test.ts`, `tests/goal-events-state.test.ts` and `tests/planning-engine.test.ts`.

## CLI

The public CLI top level provides program install (`install`), the resident service (`service`), safe uninstall (`uninstall`), plugin management (`plugin`), Home snapshot and restore (`molis-work home snapshot`, `restore`, `originals`), and the `molis-work v1 <operation>` management interface. The v1 operations are listed below:

```text
review-request
```

(The Goals commands that were hardcoded, `init`, `snapshot`, `active-goal` and `goal-tree-*`, were removed in batch 44, PEQ-15, and no old name is kept. The CLI keeps only the platform's general protected review read.)

Each v1 command names a project of this Home with `--project <project ID or name>` (the project's database is found in the catalog database; an ID is tried first, and a name shared by several projects is always refused with each project's ID listed), or names the project database with `--db PATH` and carries the current project's `project_id` in the JSON. There is no default path. Complex input can be passed through `--json` or `--file payload.json`. `review-request` reads the pending request by the original action `action` and `request_id`, or looks back with an exact `reference`. The resident Host supplies the person's local identity and the management source. The command line records no decision: a model may be typing in the terminal, so the person decides in the Molis Work workbench. For everyday notes, reports, agreements, closing and continuing, use MCP or the Web.

The plugin author's four commands (`molis-work plugin create`, `dev`, `pack`, `install`) are in the [plugin development handbook](platform/PLUGIN-DEVELOPMENT.md#create-and-run). `create` writes a small working plugin: one page, one action that reads and one that writes. `dev` and `pack` fail on a missing translation or a mismatched argument name in a declared language, and so does packing a content package. Hints such as unused keys and keys looked up at runtime go into `locale_notes`; see the handbook's [UI text and language files](platform/PLUGIN-DEVELOPMENT.md#ui-text-and-language-files) for how to read them.

`molis-work plugin pack` checks the Manifest, files and declarations as it packs, and when `state_machines` are declared it prints the matching machine list. It only reads the source directory and does not start the plugin. For how to write them see [Manifest-declared Skill](../skills/molis-plugin-dev/elements.md).

The minimal real evaluation command for an isolated Home is `pnpm eval:run` (`tsx scripts/run-evaluation.mts`). The default `--mode stand-in` starts the real Host, plugins, the Prologue runtime and `system.observation` / `system.evaluation` in a temporary isolated Home, and cleans up the temporary directory automatically. `--verify-reproducible` checks in two independent temporary Homes that the verdict digests are the same. `--mode live` by default uses the Gemini family (`gemini-2.5-flash`, `https://generativelanguage.googleapis.com/v1beta/openai`) and reads `GEMINI_API_KEY` (or `MOLIS_EVAL_API_KEY`) inline; reading or writing `~/.molis-work` is strictly refused. See the [Evaluation service document](horizontal/evaluation.md).

For a large made-up Home to measure or walk through, run `node --import tsx scripts/evaluation/scale-home/seed.mts --out <new directory>` after a build. It keeps the Home it fills, and refuses the product's own; see [what goes in](../scripts/evaluation/scale-home/README.md).

## Project structure

> The repository is a plugin base plus many plugins in one monorepo. The package list follows `scripts/workspace-packages.mjs`, and the current count is printed by `pnpm workspace:check`. Maturity is marked with the four words of [SSOT-MATRIX](SSOT-MATRIX.md) §2 (`production`, `experimental`, `slice`, `absent`), where `absent` is used only for target paths that have no package yet. The root package only assembles the product launchers and exports no code. For the real status and owners see the [architecture SSOT index](SSOT-MATRIX.md).

```text
apps/                        Product entries and composition-root boundaries
packages/                    Foundation packages; public contracts are declared by the exports of contracts' package.json
server/                      Cloud Rust server library and D1 migrations (sync, team IM, team access, realtime rooms, team AI, managed AI gateway); local chat and continuation live in `modules/local-collab/`
modules/                     Owners of business facts; for current packages and future target paths see SSOT-MATRIX §5
horizontal/                  Horizontal runtime services and platform product services (memory, placement, search, project knowledge)
plugins/                     Preinstalled plugins; the list comes from the registry
packages/plugin-runtime/     Local plugin lifecycle
packages/plugin-sdk/         Manifest, plugin action and service declaration APIs
plugins/official-integrations/
                             Service declarations, actions and source implementations
apps/workbench/              Workbench shell: bottom bar, plugin picker, navigation derived from the Manifest, and plugin page wiring
apps/desktop/                AP4 Desktop Shell, Panel, menu bar, Tauri native adapter, and headless server command (`src/server.ts`)
apps/mcp/                    Platform MCP schema, protocol and project tool dispatch; plugin contributions are composed by the Host from the Manifest
packages/ui-host/            UI Contribution registry, surface render and Slot mount validation
packages/design-system/      AP3 theme preferences, browser visual foundation and layered styles
plugins/native/feed/         FD4 Feed/Attention/Source UI and HTTP route table
plugins/native/goals/        Goals plugin; owns the Goal facts and the event protocol
                             Current user decisions, finite structure proposals, sources and history facts
tooling/plugin-cli/          Plugin CLI boundary; the real development tooling is implemented by DV3
scripts/workspace-packages.mjs
                             Checks of the package list, manifests, entry points, READMEs and Contract wiring
apps/desktop/launchers/mcp/server.ts            MCP launcher entry; protocol belongs to apps/mcp, assembly to Local Host
apps/desktop/launchers/web/server.ts            Web launcher entry; HTTP/resource assembly belongs to Local Host, pages to the workbench and plugins
apps/desktop/               Desktop platform and native adapter; the old src/desktop is removed
horizontal/installer/src/
                             The only implementation of install, Runtime integration, the resident service and safe uninstall
apps/local-host/tooling/     Build records and npm package generation; calls the public Local Host API
apps/desktop/tooling/        macOS build, Runtime payload, install and launch scripts
apps/desktop/launchers/cli/main.ts              CLI launcher entry; CLI protocol (`src/cli-protocol.ts`) and assembly belong to Local Host, headless `server` command to `apps/desktop/src/server.ts`
apps/desktop/src-tauri/      Cargo/Tauri configuration of the macOS App; the Rust entry is in apps/desktop/adapters/tauri
docs/screenshots/            README product screenshots
skills/molis-plugin-dev/     Plugin development Skill (ships with the install; not mounted on a Runtime automatically)
tests/goal-events-state.test.ts
                             State transitions of current requirements, decisions, completion and continuing
tests/goal-event-imported-requirements.test.ts
                             Retention of imported requirements, original history and approvals
tests/goal-tree-event-flow.test.ts
                             Finite tree proposals, user decisions, graph and transaction boundaries
tests/command-entry-chain.test.ts
                             Current MCP/Host/CLI entry composition and persistence
tests/host-entry-consistency.test.ts
                             Composed calls, concurrent queueing and the Host resource lifecycle
tests/mcp.test.ts            MCP audience, permission and connection regressions
tests/mcp-action-catalog.test.ts
                             The external MCP catalog: platform tools plus authorized actions
tests/web.test.ts            Web data and interaction regressions
tests/desktop-tui.test.ts    Third-pane launch, panel and local PTY regressions
tests/i18n.test.ts           UI language regressions
tests/uninstall.test.ts      Regressions for keeping user data, strong confirmation and the restore receipt
PRODUCT.md                   Product definition
docs/design/DESIGN.md        Unified UI design guide
docs/SSOT-MATRIX.md          The authoritative index of architecture, package status and migration owners
docs/system/                 Layers, dependencies, boundaries, call chains, glossary, home data and repository hygiene
docs/modules/                Fact owners and API boundaries; includes future targets and concept documents for what has moved into plugins. It does not map one to one to the existing Module packages; SSOT-MATRIX rules
docs/horizontal/             Technical boundaries of services under `horizontal/` (services without a dedicated file here, such as Appearance, Blueprints, Code Intelligence, Mainline, Permissions, Plugin Studio, Prompts and Surfaces, document their boundaries in each package's README)
docs/platform/               Plugin, Storage, Exchange and UI platform mechanisms
specs/archive/molis-work-architecture-reorganization/spec.md
                             The full confirmed Contract of this reorganization
```

### Development rules during the reorganization

- The root `pnpm build` first builds the workspace packages incrementally, then recompiles the launchers and refreshes the install build fingerprint. `pnpm build:clean` forces a complete rebuild. `workspace:*` runs only the workspace packages, and `*:all` runs both.
- New code may call another owner only through its public entry point. Deep imports, cross-Module Stores and an App writing a business database directly are forbidden.
- A package that is already built must have a real implementation: no fake Provider, fake Store, UI entry or pretend-success API. Targets that are not built yet stay only in the `absent` rows of the SSOT.
- Each migration slice updates the target package README and the matching Module/Service document at the same time.
- The length of files, classes and functions is only a review suggestion and is not a gate; see the "size reference lines" in [Code quality and anti-corruption development standard §1](system/CODE-QUALITY-AND-ANTICORRUPTION.md#1-single-responsibility-and-no-over-abstraction).

## External MCP

The only external entry is `molis-work-mcp`: the connection tools, plus every authorized action. For the order of writing a plugin and the choice of elements see the [molis-plugin-dev Skill](../skills/molis-plugin-dev/SKILL.md). For the author's steps see [Plugin development · External MCP](platform/PLUGIN-DEVELOPMENT.md#the-molis-work-mcp-server). For the Runtime Skill protocol see [MCP access](mcp.md).

### Call chain

```text
molis-work-mcp
  apps/desktop/launchers/mcp/server.ts     Process entry
  apps/local-host/src/mcp-server.ts        Assembly, live discovery, dispatch by catalog entry
  apps/local-host/src/mcp-action-client.ts Asks the Unified Permission Service every time: the client's switch in this space, the allow for a single action
  apps/local-host/src/mcp-authority.ts     Platform tools + actions that are authorized and available; the same gate for list/call
  apps/local-host/src/action-gateway.ts    Actions → the resident Web Host
  apps/mcp                                 Platform schema, protocol, connection tools, management tool dispatch
```

Every `tools/list` and `tools/call` reads the current catalog and grants. A client that is already connected also sees changes, and the call checks again. For now `tools/list_changed` is not sent proactively. When the official launcher has an explicit Runtime Home, it gets actions from the resident service of the same Home. When the service is offline, only the connection tools remain.

`tools/call` dispatches by the catalog entry's `source`:

| source | Goes to |
| --- | --- |
| `action` | The same ActionClient. The official stdio enters the resident Host's registry and execution queue through the local channel. A Runtime's writes use the session identity as the audit author |
| `platform` and a connection tool | The runtime-context handlers of `apps/mcp` |
| The other `platform` entries (management entries) | `dispatchMcpProjectTool` after the Host injects the identity |

### Where to change

- **Adding a business capability**: the plugin declares the action contract and handler and registers them in the same catalog through the SDK/Runtime. If the action's `audiences` include `mcp`, it appears in the authorization list. No MCP master table, no branch by name and no separate MCP registration is needed. Accounts and personal artifacts must still obey the contract of their actual owner.
- **Authorization and the settings page**: each external client has one switch per space, stored in the Unified Permission Service. While the switch is on, reads and ordinary writes pass on the space default, and an outbound send or a deletion needs the person's allow for that one action. The decision is in `mcp-action-client.ts`, and the settings route is in `web-mcp-action-settings.ts`. The management entry is the system “Capabilities › External access”. There is no switch by tool name.

`agent.mcp` is an in-plugin Agent calling an external MCP, which is the opposite direction. Do not reuse it.

## Front end and the component board

For UI, interaction and component choice, always check the [design guide](design/DESIGN.md). The [design Skill](../skills/molis-design-ui/SKILL.md) locates the chapter by task. [Plugin views](../skills/molis-plugin-dev/ui.md) explains the SDK and how the Host connects.

Open `/__ui/catalog` in an isolated development environment to compare the shared components and variants. For the entry, the samples and the test commands see the [component board](../tooling/design-board/README.md). For who owns the shared rendering and styles see the [design system](../packages/design-system/README.md) and [UI Platform](platform/UI-PLATFORM.md). After changing behavior the person can see, go through the real page by the [verification guide](design/DESIGN.md#verification).

## Development verification

Follow [decision 85](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-85) and [decision 86](../specs/post-anticorruption-roadmap/reference/decisions.md#decision-86): the **Step-0 pre-batch breakdown and Mode S/L/P/C assessment (small PRs per plugin or per independent feature, in parallel; no large cross-plugin or cross-feature PRs)** and the **T0 / T1 / T2 three-tier precise verification discipline** (pick commands by the area the change affects; do not build and retest the whole repository every few lines. For the full rules see [Parallel development sections 1 and 5–8](system/PARALLEL-DEVELOPMENT.md#5-builds-tests-and-the-machine-slot)):

- **Warm worktree**: `pnpm worktree:new <lane>` (supports `--from <ref>` for stacked branches, `--filter <pkg>` for a first-round prebuild, and reuse of the offline dependency / safe build cache).
- **T0 · Coding loop (2–10 s, no global `machine-slot`)**: a single-package build `pnpm --filter <package> run build` (or `tsc --noEmit`) + a single-file unit test `node --test <file>` (or `node scripts/run-tests.mjs` to run 1–3 explicit non-browser unit test files). Unit tests of a new plugin or module use `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` by default (zero unrelated built-in plugins).
- **T1 · Before opening a PR with the final change (run once, 2–3 min)**: `pnpm t1`, which runs in order `pnpm build`, `node scripts/affected-tests.mjs --run`, `pnpm health:check`, `node scripts/check-spec-coverage.mjs --strict-refs`, `pnpm boundary:check`, `pnpm lint:ci`, `pnpm secrets:check` and `pnpm typecheck:tests`.
- **Efficiency self-check (`pnpm dev:efficiency`)**: in the middle of a session (about every 30 minutes / 25 tool calls, or after 2 failures in a row) run `--hours 4` to check the 6 red lights and correct course at once. At the T1 handoff run `--hours 24`. Weekly or at a phase gate run `--hours 168` to keep non-development idle time at `< 30%`.
- **T2 · Full `full-suite` (CI only; not run for everyday PRs)**: run in CI only for the nightly `main`, phase gates (`57`/`76`/`90`) and core engine package swaps (`packages/storage`/`packages/kernel`/`@prologue/sdk`). **Do not run the full suite locally.**

### Command reference

```bash
# T0 · Single-package build and single-file unit test (coding loop, no global slot)
pnpm --filter @molis-ai/molis-work-plugin-goals run build
node --test tests/goal-events-state.test.ts

# T1 · Final handoff (run only once before the PR): build, affected-tests, health:check, check-spec-coverage --strict-refs, boundary:check, lint:ci, secrets:check, typecheck:tests
pnpm t1
pnpm dev:efficiency --hours 24

# On-demand full workspace / release checks (not coding-loop commands)
pnpm workspace:check
pnpm boundary:test
pnpm workspace:verify
pnpm typecheck:all
pnpm package:npm
```

To check one package on its own, use its official name, for example:

```bash
pnpm --filter @molis-ai/molis-work-plugin-goals typecheck
pnpm --filter @molis-ai/molis-work-plugin-goals run build
pnpm --filter @molis-ai/molis-work-plugin-runtime typecheck
pnpm --filter @molis-ai/molis-work-integration-catalog typecheck
```

`workspace:check` checks only the F2 package list. `boundary:check` scans real imports, dependency direction, Contract entry points and dependency cycles. `workspace:verify` is the complete package guardrail shared by local runs and CI.

### Page asset sizes

An on-demand tool that does not block CI (`113-2`). After you change styles, client scripts, plugin client bundles, `/desktop/pty-client.js` or fonts, and want to see the sizes, run `node scripts/gates/page-assets.mjs --base origin/main` after `pnpm build` (`pnpm page-assets:check` also compares against `origin/main` by default), and write the result into the PR. Batch 100 `100-2` (decision 58) replaced the byte-by-byte task allowances with a unified table of route and total-payload budgets, [`tooling/gates/page-asset-budgets.json`](../tooling/gates/page-asset-budgets.json) (the old `tooling/gates/page-asset-allowances/*.json` are retired):

- It checks total bytes per route or plane: `workbench`, `arrival`, `settings`, `pluginFrame` (including `/assets/molis-work-plugin-frame.js`, `/assets/molis-work-composer.js` and `/desktop/pty-client.js`), `pluginPacks` (all of `/assets/molis-work-plugins/*`) and `fonts`.
- Every non-font asset is bound by `maxSingleAssetBytes`, and every plugin bundle by `maxPluginAssetBytes`. An asset path that is not classified in the budget table fails at once, so nothing is missed.
- Normal development changes within the route budgets need no byte-by-byte allowance file. Against the `merge-base`, the tool reports routes that exceed the caps in `page-asset-budgets.json`. To raise a cap, write the reason in the PR and have review look at it; you need not ask the person first. `--report [--json]` only measures the current build and shows bytes and gzip for each file. The budget groups a plugin’s `client.mjs` and `client.css` from `apps/local-host/dist/preinstalled-plugins/<uuid>/<digest>/` under the plugin pack. The frame loads these files from the keyed installation paths under `/plugins/<uuid>/`.

Routes are discovered from the Host's `web-assets.ts`, the plugin registry and `dist/web/pty-client.js`. For the exact reading range and its limits see [`scripts/gates/page-assets-measure.mjs`](../scripts/gates/page-assets-measure.mjs).

### First-screen bytes

An on-demand tool that does not block CI (`113-2`). After `pnpm build`, run `node scripts/gates/first-screen.mjs --base origin/main`. It starts a real temporary Home and a fixed project seed with the first-screen HTTP sampler, and, following the [first-screen list](../tooling/gates/first-screen.json), measures the real cold and warm bytes, in Chinese and English, of the arrival page (`arrival-empty`), the project chooser (`chooser`), the default workbench (`workbench-default`) and the workbench with all plugins (`workbench-all-plugins`). It compares them with the `firstScreen` cold and warm caps in [`tooling/gates/page-asset-budgets.json`](../tooling/gates/page-asset-budgets.json) (the sample project `workbench-demo` is only reported). It fails if any registered path returns an error, a response is truncated, or the first SSE event times out. To raise a cap, write the reason in the PR and have review look at it.

When a change touches the first-screen routes, the static asset list or the shell loading order, do a leak check through an independent browser as needed (it is no longer required unconditionally before every batch starts). After the build, run:

```sh
node scripts/machine-slot.mjs run browser --label 'first-screen audit' -- node scripts/first-screen-report.mjs --runs 1 --pages arrival-empty,chooser,workbench-default,workbench-all-plugins,workbench-demo
```

`audit.json` lists the unregistered GETs the browser actually sent, the non-GET or other-origin requests that were measured but not replayed, and the registered paths that were not observed. Review checks the list differences. If the Host is interrupted, a page or registered resource response fails, or sampling does not finish, the report exits non-zero and keeps the last complete result.

### Scan for secrets before pushing

Scan for secrets before pushing: run `git fetch origin main` first, then `pnpm secrets:check`. It scans commit by commit the lines this branch adds since its merge base with `origin/main` (`scripts/check-secrets.mjs`). It looks for OpenAI/Anthropic keys (`sk-…`, `sk-ant-…`), GitHub tokens (`ghp_…`, `github_pat_…`), Slack tokens, AWS access keys (`AKIA…`), Google API keys (`AIza…`), private key blocks, JWTs, and quoted literals of at least 12 mixed letters and digits that follow a name such as `api_key`, `secret`, `password` or `token` (references, `${…}`, placeholders and URLs do not count). Names also include keys such as `secretKey`, `private_key`, `aws_secret_access_key` and `clientKey`, that is, a key that begins with secret, private, access, client, auth, signing or encryption (a bare `key` does not count), and a type annotation may sit between the name and the `=` (`const apiKey: string = "…"`). Files whose names contain quotes, backslashes or control characters (git quotes and escapes them in the diff header) are scanned too, and control characters in a file name are escaped in the log. When reading the diff, external diff drivers, textconv and diff.noprefix are turned off, so the local git configuration has no effect. A hit prints only the file, line number, rule and the first 4 characters of the value, never the whole value. The first step of the CI `checks` job runs the same command (it fetches the full history; a PR uses its base branch, a merge queue uses the queue base, and a push to main uses the commit before the push), and it blocks the merge through `Verify`. The test of the rules themselves, `tests/secret-scan.test.ts`, runs in the same job's step "Build product contracts hold".

- A real credential: do not just delete it in a later commit, because it is already in the history. Remove it from every commit with rebase or squash, then rotate the key. Keep keys in the Home's key store or in environment variables, and keep only a reference in the code.
- Test data that is already on main: write the exact value (or a `/regex/` anchored with `^…$`) together with the reason into `tooling/gates/secret-allowlist.txt`, one entry per line: `<value>  # reason`. A line without a reason makes the scan exit with an error. Do not loosen the rules just to make the scan pass.
- `node scripts/check-secrets.mjs --all` audits the whole tree, and `--base <ref>` changes the base. It does not read unquoted values in YAML, does not look at binary files, and does not recognize passwords that have no fixed shape.

### Release artifact verification

The current Desktop payload contains the root dist, the official workspace runtime dependencies, the Runtime Skill, Node, and the vendor provenance and license assets. It contains no second business implementation. npm uses `pnpm package:npm`: it builds in full first, then Local Host tooling generates `release/npm/*.tgz` in a temporary directory. For another output directory use `pnpm package:npm /absolute/output`. Do not run npm/pnpm pack directly in the source root. It prints the right command, which avoids producing an uninstallable package that contains workspace:*.

The npm artifact ships the workspace and vendor JavaScript packages that are actually depended on, and keeps the release assets by each package's files declaration. Registry dependencies are installed normally by the consumer. The PTY does not bring in the build machine's binaries, and Node is not attached. The consuming environment needs Node 24.15.x: the project databases use the SQLite that comes with it, and on another Node every plugin statement is refused, which is said at start. For local acceptance, first run `npm install /absolute/archive.tgz` in a new directory (install scripts must not be skipped), then run `node tests/npm-distribution-smoke.mjs /absolute/consumer`. This check goes through the real product entry points to verify the CLI, the declarations of the bundled dependencies, data after a SQLite reopen, PTY output, Home install and upgrade rollback, the MCP handshake when the source package is unavailable, and the uninstall preview and confirmation. It supports only the current Unix test host and does not claim to verify other platforms.

The sentence above describes the current release artifact. The full DV4 release acceptance in a clean environment is still not finished.

## Account environment startup

On first use, with Node 24.15.x and pnpm 11.9.0, run `pnpm install --frozen-lockfile` and `pnpm build`. Fill in the ordinary configuration for the chosen environment, and copy the same-named files from `secrets.example/` into the ignored `secrets/`. The current account client needs no provider secret, and Work's template contains only comments.

| Command | Auth | Work | Home |
| --- | --- | --- | --- |
| `pnpm start --env dev` | `http://127.0.0.1:8787` | `http://127.0.0.1:4207` | `~/.molis-work-environments/dev` |
| `pnpm start --env test` | `https://auth.test.molis.ai` | `http://127.0.0.1:4207` | `~/.molis-work-environments/test` |

Before starting, it checks the Node version and the terminal build tools. If the terminal tools are missing, other features still work; add `--strict-native` to stop the start when the check fails.

`--desktop` starts the desktop UI from the current checkout and attaches to the same Host, which passed the local identity check. Stop the Work you started last time before starting. The account session expires with the local session generation after the switch, and the two Homes and the project files are kept.

When the installed macOS app is opened for the first time or updated, and there is no running local service or managed resident service, the desktop first runs the Host inside the app package, shows the page after it passes the identity check, and installs the separate command line and MCP programs in the background. For a short time after the first open, the command line may not be ready yet. If the install was interrupted, open the app again to retry. When the desktop restarts with the same version, build time and release tier, it keeps using the Host inside the package. If you hit a start error, open the log folder from the menu bar and look at `desktop-host.log`.

<a id="local-login-test"></a>
### Local login test (dev)

Prepare the dev environment and the Auth v1 client following the Auth repository's deployment notes, then run `npm start -- --env dev`. In Work run `pnpm start --env dev` and open 127.0.0.1:4207, and complete authentication with an account of a configured provider. If the start fails, check Auth's client registration and the fixed port.

The macOS installer generates the public account and sync configuration from the matching environment's properties. The default local build (dev) uses the local Auth (`127.0.0.1:8787`). That service must be started first and the installed app's callback registered; it does not connect to the test or production account service automatically. The installed app is registered with `http://127.0.0.1:4173/account/callback`, and source development with `http://127.0.0.1:4207/account/callback`. In the test environment, `desktopClientId` and the source's `clientId` are bound to the two callbacks respectively. If the installed app uses a fallback Host port, the exact callback needs port 4173 to be available again before login can finish. The installer package contains only the public configuration that the client needs.

The test installed app is shown as Molis Work Test (`com.molis.work.test`) and uses `~/.molis-work-environments/installed-test`. The test installed app starts its own Host, and skips the production product's resident service registration when it upgrades. Source test still uses `~/.molis-work-environments/test`, and the production installed app keeps using the existing Home.

`pnpm start --env test` starts Work on the same source port 4207; login connects to `https://auth.test.molis.ai` and sync connects to `https://work.test.molis.ai`. With a fixed port, only one Work process runs at a time. After login you enter the personal space, and choose in the sync settings what to sync.

When `syncOrigin` is empty, sync is not available. In dev you may choose the local sync service at `http://127.0.0.1:8788`, and prod uses the official HTTPS entry approved by the platform. A changed address takes effect after a restart.

### Inventory of test file types

`pnpm typecheck:tests` checks all tests and their type dependencies with a strict noEmit configuration. It passes cleanly and runs as part of `pnpm t1` and the CI `checks` job (Decision 107 `#52`). For historical background, see the [D0069 stage record](reviews/daily-quality/2026-11-08-test-types.md).
