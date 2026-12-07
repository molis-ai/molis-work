---
name: molis-plugin-dev
description: The single standard for building Molis Work plugins, hand-written or authored in Plugin Studio—delivery process and quality bar, Manifest, unique UUID identity (no plugin versions, same-name AI disambiguation), uniform independent partition DBs, single ExtensionHost process, lazy srcdoc iframe UI, UI catalog components, HTTP, browser client, Host wiring, actions and capabilities (the five effect classes), consumer scenes, MCP, events, artifacts, ports, state machines and state vocabularies, agent, SDK/CLI, integrations, and permanent-by-default permissions. Use when creating or changing a plugin, designing or coding a Studio plugin, connector, actions and their MCP exposure, action_scenes, plugin-stage, catalog, or plugin platform contracts.
---

# How to Build a Molis Work Plugin

Start from what the person is looking at and what they can do in that moment, then declare the Manifest and connect it to the unified Plugin Runtime. Never start from MCP, events, or judgment functions.

Choose what you are shipping first:

| What you are shipping | First step |
| --- | --- |
| Local JavaScript plugin | Run `molis-work plugin create` (allocates a unique UUID), then run `plugin dev` to save and read back a record. [Installed CLI workflow](authoring.md#installed-cli-workflow) |
| Installable plugin or integration | Build a package with its plugin UUID. The installer compares its full digest and asks the person to confirm changed content. [Package and install](authoring.md#package-and-install) · [Integrations](integrations.md) |
| Methods (Skills) for Assistant or Coding | Import a local `SKILL.md` folder in Settings, or pack a `pack-content.json` + `skills/` folder with `plugin pack`. [Skills-only packages](skills-and-kits.md#skills-only-content-packages) |
| Built-in plugin shipped with the repo | Register in your workspace package — built-in, Studio-authored, and installed plugins share the exact same unified runtime and partition storage model. [Host wiring](host.md) |

**All plugins share one identical runtime model (Decision 70)**: Official built-in, personal, third-party, and Studio-authored plugins all run on independent partition SQLite libraries (`WAL + synchronous=NORMAL` + lazy open), one single isolated ExtensionHost process, one lazy `srcdoc` iframe host (split panes mount only the currently visible N panes), one shared action directory, one `UnifiedPermissionService`, and one craft bar. At most an optional display-only `official` badge distinguishes bundled plugins — zero runtime origin branching, zero runtime signing, and zero publisher trust tiers. [Delivery process](process.md) · [UI quality bar](ui.md#quality-bar-all-plugins) · [Capabilities](capabilities.md)

CLI command grammar, MCP registration rules, action admission cases, and package schemas live in [`docs/platform/PLUGIN-DEVELOPMENT.md`](../../docs/platform/PLUGIN-DEVELOPMENT.md). Whenever a contract first ships, update the corresponding section here and its SDK test in the same PR. Plugin Studio consumes this exact Skill.

Packages carry a UUID, an author display label, and files. Review changed bytes under the existing UUID before replacement, and use the installation's package digest for repair and recovery.

## Where to Read

| What you need | Read |
| --- | --- |
| Eight delivery steps from idea to publish | [process.md](process.md) |
| Capabilities: five effect classes (`read`, `local_write`, `exec`, `external_send`, `destructive`) and callers | [capabilities.md](capabilities.md) |
| Surfacing content in global search and record jumping | [search.md](search.md) |
| Listing/previewing files in the sidebar Files tab; custom sidebar tabs | [files.md](files.md), [ui.md](ui.md#sidebar-tabs-side) |
| Designing a plugin in Plugin Studio | [generated-design.md](generated-design.md) |
| AI boundaries for Studio-authored plugins | [generated-ai.md](generated-ai.md) |
| Coding & sandbox verification for Studio-authored plugins | [generated-code.md](generated-code.md) |
| Manifest field reference & 22 Opt-In platform scenarios (`S01..S22`), refresh, and plugin-owned limits | [elements.md](elements.md) ([Refresh & Invalidation](elements.md#1-refresh-and-invalidation) · [Manifest Scenarios](elements.md#manifest-scenarios)) |
| Views, slots, client factory, UI primitives | [ui.md](ui.md) (full visual tokens, 4 skins, F1 typography, motion & feedback: [molis-design-ui](../molis-design-ui/SKILL.md)) |
| UI copy, locale files, appearance variables, model language | [text-and-appearance.md](text-and-appearance.md) |
| Wiring a built-in plugin into this repository | [host.md](host.md) |
| Opt-in state machines, transitions, and families | [state-machine.md](state-machine.md) |
| SDK, CLI, storage, and isolated testing (`createIsolatedPluginHarness`) | [authoring.md](authoring.md) |
| Personal-space sync collections, snapshots, and incremental replicas | [sync.md](sync.md) |
| Skills for Assistant/Coding, content packs, and Settings › Kits | [skills-and-kits.md](skills-and-kits.md) |
| Calling models, running Agents, prompts, and model settings | [molis-prologue-ai](../molis-prologue-ai/SKILL.md) (skip for pure non-AI work) |
| AI interactive flows: questions (`ask-user`), action cards (`suggest-action`), object references, single continuation (`needs_input`) | [molis-prologue-ai](../molis-prologue-ai/SKILL.md#interaction-asking-suggesting-a-step-referencing-objects), [search.md](search.md), [generated-ai.md](generated-ai.md) |
| External services, OAuth, connections, secrets | [integrations.md](integrations.md) |
| Cross-surface continuity: subject readers, revision checks, page declarations, notifications | [continuity.md](continuity.md) |
| Placement: personal space vs projects, move/copy/convert, location bar & toasts | [placement.md](placement.md) |
| Partition storage (`databases.partition`), overview & due reminders, push, market categories, dependencies | [partitions.md](partitions.md) |
| Contextual entry points: selection offers, intake creation, attach to existing objects | [contextual.md](contextual.md) |
| Reference plugins to model after | [examples.md](examples.md) |

In this repository, `.cursor/skills/molis-plugin-dev` already points here. See [Install](#install) at the end for external agents.

## Ask Four Questions First

1. **What object is the person looking at?** A message, document, source, or Goal — not "the whole system".
2. **At what moment?** Opening the plugin, an item arriving, opening a row, or an Agent taking action.
3. **What happens on click?** Mutating state, opening a view, publishing an Artifact, or calling an external service. Every fact has one owner (`docs/SSOT-MATRIX.md`): call the owner's public actions for foreign facts (Goals, Feed items, attention, Artifacts); store your own objects in your own partition library.
4. **Who else uses it?** Human clicks only → UI + actions/HTTP + client. Agent or external MCP too → declare `audiences` on public actions so they appear in the shared catalog under real grants. Judgment consumption → declare `action_scenes` with real triggers, bindings, and consumers. Cross-plugin notices → events. Pulling external systems → integration.

If you cannot answer all four, stop and clarify the design before writing empty Manifest fields. Write `specs/{slug}/spec.md` whenever behavior or UI changes.

## Choose Kind and Family

| `kind` | When | Notes |
| --- | --- | --- |
| `app` / `native` | Plugins providing views, routes, or actions (converged into one unified plugin model running in the single ExtensionHost with independent partition DBs) | Wiring details in [host.md](host.md) |
| `integration` | External system → Connector / Signal | GitHub, Gmail, RSS (incl. YouTube channels), Catalog |
| `content` | Declares skills and other content for the catalog | Skills-only package, including one assembled from a local folder |

Never import another plugin's implementation. Use `official` only as an optional display badge — runtime behavior is 100% uniform.

Copy the closest family instead of mixing patterns:

| What the person works with | Family | Reference |
| --- | --- | --- |
| Triaging incoming items | Master-detail stage | Feed, Inbox |
| Authoring docs / tables / forms / slides | Local authoring | Pages, Forms, Dataset, PPT |
| Highlighting the next suggested action | Judgment consumer | Feed capture, Inbox next step (judgment rules live in `modules/judgment-rules`) |
| Quick unstructured capture | Island | Lingguang (`island`) |
| Timed wakeups | Scheduler | Schedule |
| Workspace files / diffs | Port graph | Diff, Git (`tests/fixtures/snapshot-reader-plugin.ts`; file snapshots come from `system.materials`) |
| Agent-driven coding | Runtime app | Coding |
| External feeds & OAuth | Integration | GitHub; Gmail for OAuth |

## Authoring Order

1. **Objects & moments** (the four questions above).
2. **Manifest identity (Decision 70)**: Identify every plugin by a **unique lowercase UUID** (`plugin_uuid`, version digit 1–8, standard variant; bundled Host UUIDs and the `system.` prefix are reserved). Official built-in plugins keep fixed UUIDs and may display an optional `official` label; an independent plugin gets a fresh UUID. **No plugin version and no publisher signature**: omit `version`, `upgrade_compatibility`, and `publisher.signature`, with no reverse-domain namespace lock. Identity is UUID + content digest; changed content under the same UUID prompts a replacement confirmation, and a breaking-schema upgrade installs a new plugin with a new UUID ([elements.md](elements.md#versionless-identity-and-replacement)). Display `name` may collide across plugins — routing, libraries, and grants all key by UUID, and discovery returns all same-name candidates (UUID, display name, official badge, summary, capabilities) so AI disambiguates in context. Declare `entrypoints` and external boundary `permissions` (side-panel browser origins go in `surface:browser` `origins`, see [ui.md](ui.md)). **Enabled plugins in the same partition call each other's enabled actions, tools, and platform services under `scope_default` — never write a `capabilities.consumes` allowlist or duplicate target permissions.** Manifest parsing is lenient (no runtime `output_schema` veto or `additionalProperties: false` lock).
3. **Where it runs**: Stateful plugins enable per partition (Personal Space and every project are isomorphic) and declare an independent partition database `databases.partition` (`WAL + synchronous=NORMAL` + lazy open; see [partitions.md](partitions.md)). Judgment rules live in `modules/judgment-rules`. Plugin Studio and Shelf are platform surfaces ([`host-surface-list.ts`](../../apps/local-host/src/host-surface-list.ts)), not project-enabled plugins.
4. **UI slots & contributions**: Valid slots are `navigator` | `stage` | `settings` | `island` | `side`. Master-detail views reuse `renderPluginStageShell`. See [ui.md](ui.md).
5. **HTTP**: Declare Manifest `routes`; the Host mounts them under `/api/plugins/<plugin_uuid>/` and forwards through `bindPluginActionRoute` to registered actions. Undeclared paths never reach the plugin.
6. **Browser client**: Bundle via `CLIENT_FACTORY_SCRIPT` / `workbench.clientFactory` (`src/browser/factory.ts`) so the lazy `srcdoc` iframe runs interactive controls. Static HTML alone is not enough.
7. **Actions & handlers**: Define once with SDK `defineAction` so UI, workflows, Agents, and authorized MCP share one implementation; HTTP routes forward thinly to actions.
8. **Judgment consumption**: Register `action_scenes` and implement real bindings, context prep, and consumption ([host.md](host.md#connecting-to-unified-judgment-scenes)). Never add Host scene whitelists.
9. **Searchable content**: Provide one object reader per kind and declare a search source (`defineSearchEntriesAction`); never touch search indexes directly ([search.md](search.md)).
10. **External MCP exposure**: Actions expose automatically via `audiences` and `UnifiedPermissionService` (actions carry no version suffix, and there is no separate MCP export block). Same-name actions disambiguate via short UUID suffix + name/summary. Never accept trusted identity in action input schemas; external clients receive per-client long-lived grants in **Settings › External AI Tools**.
11. **Artifacts**: Durable, syncable, typed outputs (`artifacts.produces`). Judgment logs are not Artifacts. Define new types in contracts before producing them.
12. **Plugin event bus**: Publish via `services.events.publish` and handle via `onEvent`. Keep distinct from `action_scenes` and Integration signals.
13. **Ports**: Declare `ports` only when real typed Artifacts connect (`optional: true` for optional inputs; `input_groups` for Diff). Missing bindings never block startup.
14. **`agent`**: Add only when the plugin runs an Agent; register prompt bodies in `PluginDefinition.agent_prompts`. `agent.mcp` is never an external MCP export switch.
15. **Integration**: External protocol → Signal / Feed; account settings live in `workbench.settings` while source tasks remain in Feed.
16. **Wire & verify**: Built-in plugins follow [host.md](host.md); standalone packages follow [authoring.md](authoring.md). Use `reminders.add/cancel` for standard reminders (never roll custom timers). Cross-time permissions for schedules, reminders, and background wakeups live in `UnifiedPermissionService` keyed by stable plugin UUID (**permanent by default**, surviving uninstall/reinstall until `once` or manual revocation `C-09`). Startup never backfills missed runs (missed scheduled runs are skipped, never replayed), and unknown external outcomes halt further scheduling until reconciled.
17. **Replacement & data retention**: Keep the same UUID to replace a package after user review; independent plugins use a new UUID and separate library. Long-lived grants stay with the original UUID ([authoring.md](authoring.md#package-and-install)).

## Pick Only What the User Needs

| Need | Use | Do NOT use |
| --- | --- | --- |
| Primary workspace entry | `ui.views` slot `navigator` + `plugin-stage` | Custom dashboard shell or second global sidebar |
| Secondary tool view | Slot `stage` | Crowding primary switcher |
| Persistent bottom-right capture | Slot `island` | Ordinary plugin tab |
| Linked project local folders (read-only / read-write, one default working dir) | `projectDirectoryActions.get` (`projects.directories.get`), allowed by `scope_default` | Reading another plugin's DB, passing `project_id`, assuming one output folder |
| Local preferences | `settings-page` → `workbench.settings` | Putting Feed accounts in global settings |
| User-owned AI behavior settings | `settings` view with `order` (Host groups 10–90); rendered runtime pages use `stage` view with `data-settings-page` | Putting settings into the plugin switcher or hard-coding Host ordering by plugin name |
| Mutate data on click | HTTP → action → own partition DB or Module public action | Writing into another Module's SQLite tables |
| Suggest next button via judgment | Real `action_scenes` + binding + consumer | Labels only or Host allowlists |
| Let Agent perform the same task | Shared `actions` catalog + `audiences` | Duplicate handlers or hard-coded `tool-catalog` entries |
| Notify peer plugins | `events` + `onEvent` | Stuffing full payloads into events |
| Persist user-referenceable outputs | `artifacts.produces` | Using Artifacts as page RPC or leaking intermediate handoffs |
| Pass intermediate data to peers | `process_items.produces` + `ports.outputs` | Publishing scratch data into the user Artifact library |
| Consume peer outputs | `ports.inputs` | Coupling to a specific producer plugin |
| Pull external systems | `integration` + Signals/Feed | Hard-coding providers inside an app plugin |

## Non-Interference, Shift-Left & Plugin Studio (Coding Agent)

When offering a Character for a task, send the personal or project Character ID through the public role contract; the Host resolves its current instructions each round and the plugin keeps the stable selection.

**Non-Interference Principle (Decision 70)**: At runtime the platform enforces **only** the 12 Bucket C security floors (`C-01..C-12`) and `UnifiedPermissionService` (including `scope_default` within a partition). The platform **never interferes** with plugin usage, behavior, decisions, or presentation (no injected DOM/scrollbar hijacks, no aesthetic/copy/i18n-parity install blocks, no `query`-purity bans on `POST`/GraphQL/model calls/private caches, no micro-caps or `output_schema` vetoes dropping paid work). Plugins **never second-guess the user** (never refuse unfinished drafts, block archive/delete/edit, demand mandatory reason fields, or reject single-user saves on CAS).

**Plugin Studio = Specialized Coding Agent + Advanced Settings + Isolated Test Sandbox**: Studio runs the standard Prologue Agent Loop and workspace tools to author normal code plugins identical to official plugins. Engineering craft standards are exposed transparently as editable **Advanced Settings** injected as soft guidance into the Builder prompt, backed by the Isolated Test Sandbox (temporary partition DB + `ExtensionHost` + live isolated `srcdoc` preview) — advisories never block trial or install. Follow these craft guidelines in both hand-written and Studio-authored plugins:

1. **Bounded queries, indexes & pagination**: Add `LIMIT` / cursor pagination and SQLite indexes in `databases.partition` schemas; keep overview projections lean without O(N) nested queries or unbounded memory accumulation.
2. **Cooperative cancellation**: Propagate `signal` (`AbortSignal`) through loops, batches, I/O, network, and model calls, and check `beforeEffect()` before writes (deactivation/uninstall/revocation aborts in-flight signals immediately with `actions.plugin_unavailable` / `plugin.grant_denied`, enforcing `C-09`).
3. **Instant direct save + Undo**: Routine edits and user-owned assets apply in one step with `undo` + toast; reserve confirmation dialogs for truly irreversible deletes and external sends. Degrade gracefully on missing fields, unknown icons, or stale references.
4. **Craft standards at dev time, not runtime**: Follow [ui.md](ui.md) and [molis-design-ui](../molis-design-ui/SKILL.md) while respecting user skins and plugin expression.
5. **Opt-in state machines**: Omit `state_machines` for simple CRUD; declare only when multi-actor workflows need transition protection ([state-machine.md](state-machine.md)).
6. **Permanent-by-default grants & `scope_default`**: All grants (including schedules, background jobs, workflows, Coding, sync) live in `UnifiedPermissionService` keyed by plugin UUID, survive uninstall/reinstall/restart/branch changes, and stop immediately only on `once` or manual revocation (`C-09`). Never build private `*-authority.ts` or TTL tables.
7. **UUID-only identity & lean contracts**: Write clear `name` and `summary` for AI same-name disambiguation; never introduce plugin semver, signing, dormant upgrade chains, runtime `output_schema` blocks, or `additionalProperties: false` locks.
8. **Platform-Plugin Decoupling (`S01..S22`), Plugin-Owned Refresh & Plugin-Owned Business Limits**: Opt into only the Manifest collaboration scenarios your plugin needs ([elements.md](elements.md#manifest-scenarios)):
   - **Refresh sovereignty**: Declare `refresh` policy (`manual` | `event` | `interval` | `push`), implement the unified `refresh` action and `host.onRefresh`, and call targeted `services.ui.invalidate(target)` over the single multiplexed SSE. Never write fixed `setInterval` polls or `location.reload()`.
   - **Limit & pagination sovereignty**: Use cursor pagination `{ cursor, page_size }`, binary streaming, and `BlobHandle`; leave visual clipping to CSS. The platform imposes zero arbitrary business ceilings (review file/field counts, `services.evidence` refs, `services.connections.request` body size, connection `categories`/`project_hints`/`origins`, `reviews.kinds`, export row/file limits are all plugin-owned; only physical/DoS L5 floors apply).
   - **Strict Opt-In**: Omit unused Manifest blocks completely (zero participation, zero wakeups, zero side effects).

## Never Do These

- Import another plugin's implementation or Module store.
- Branch on public tool names in `LocalMcpServer.callTool` or hard-code plugin tools in `apps/mcp`.
- Put Feed accounts or Inbox lists in global settings.
- Declare `action_scenes` without real bindings, triggers, and consumers, or add Host scene allowlists.
- Omit `scheduling: "concurrent"` on actions waiting on models or external services (`tests/action-model-scheduling.test.ts`).
- Guess timeouts, cost, or rate limits from capability names — declare truthful `action.execution` facts (`timeout_ms`, `cost`, optional `max_calls_per_minute`); direct generation and background AI starts declare `metered`, while read/cancel do not.
- Skip `beforeEffect()` after async waits, swallow unknown nested outcomes as success, or reconstruct trusted identity from JSON.
- Couple installed plugin execution to Studio UI; normal Host shutdown preserves enabled intent and manual disable stays disabled until re-enabled.
- Add legacy read compatibility or old-data migrations when updating contracts (pre-release zero-migration rule).
- Hard-code plugin names, 1-of-20 private hooks, fixed business polling loops, or silent business data truncation in platform code.
- Boot a full `local-host` + 20 unrelated built-in plugins inside a single-plugin unit test — default to `createIsolatedPluginHarness` ([authoring.md](authoring.md#testing)).
- Claim release readiness from unit tests alone after visible UI changes — click through the main browser path.

## Additional Runtime Contract Notes

- **Package roles & methods**: Declare roles in Manifest `agent` (`roles`, `prompts`, `subagents`) with prompt bodies in `prompts/<prompt_id>.md` (localized variants `prompts/<prompt_id>.<lang>.md`) and full `methods` (`skill_id`, `description`, `applies_to`, `skills/<skill_id>/SKILL.md`), see [authoring.md](authoring.md#package-methods). Plain text declarations grant zero execution, directory, or tool authority.
- **Observation & membership**: Observation reports carry all facts and evidence owned by the reporting provider; partition membership changes apply selected plugins atomically.
- **Executors, image providers & exact selections**: Executors choose their own modes and input windows; image providers declare their own prompt/setting lengths; exact action selections in Home pages and Character templates retain every distinct `(provider, capability)`.
- **Workspace reads, knowledge & acceptance**: Workspace file reads return complete text/bytes within runtime bounds; knowledge location shares the model input window across named trees and reports omitted section counts; acceptance reads return named subjects in order with full requirements and per-version evidence checked by the acceptance owner.
- **Paged traversal & questionnaires**: Pass the handler's `execution_signal` or view's `AbortSignal` to `readPages` / `collectPages` (leaving the provider ready after traversal). Subject readers accept `{ subject_id, cursor?, page_size? }` via `subjectContextPage` (plain read returns full text; page sizes count Unicode code points; reauthorize every page and pass `next_cursor` unchanged until `null`). Authors choose directory label lengths, kit report counts, and Home page source counts while origin and role checks apply to every entry. Read project material history with `PageRequest` following `next_cursor` until `null`. Questionnaires may declare `max_length` / `max_count` (omitting leaves sizing to the caller). Context actions receive selections in order with each fragment's full text and owner-supplied truncation flag.

## Keeping This Skill in Sync

Whenever any contract below changes, update this directory and `docs/platform/PLUGIN-DEVELOPMENT.md` in the same PR:

- Manifest fields, UUID identity, permissions, view slots, `S01..S22` Opt-In blocks, `refresh` / `onRefresh` / `invalidate`
- External MCP protocol, `agent.mcp`, actions / `action_scenes` / same-name candidate discovery
- Search sources (`search_source`), file sources, contextual actions (`contextual.md`), continuity (`continuity.md`)
- Partition storage (`databases.partition`), overview/attention, push, market categories, dependencies (`partitions.md`)
- Skills (`methods`, `SKILL.md` frontmatter), content packs, and Kits (`skills-and-kits.md`)
- ExtensionHost, lazy `srcdoc` rendering, UI slots, `plugin-stage`, Design System rules, Host wiring, CLI/SDK `start`

## Install

This directory ships with the npm package and `molis-work install` (it does **not** auto-attach to Codex / Claude):

```bash
ln -snf "$HOME/.molis-work/<release>/skills/molis-plugin-dev" "$HOME/.cursor/skills/molis-plugin-dev"
```

Read `<release>` from `release_path` in `~/.molis-work/config/installation.json` (or `node_modules/@molis-ai/molis-work/skills/molis-plugin-dev` from the npm package).
