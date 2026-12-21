# Local Host and Host Client

## In plain words

The Local Host is the "assembly room" of the local product. Web, CLI and MCP used to each open the databases and create their own Store and Coordinator, so one project could have several business runtime objects at the same time. That work now happens in one place: an entry point only says which project it connects to, and then calls capabilities through the Host Client.

This is not a new Coordinator that manages all business. The rules of Goal, Project, Feed and the others stay with their own Module. The Host only assembles the implementations, reuses one Runtime, and releases resources together when it closes or restarts.

The management CLI (`molis-work v1`) and the management MCP reach a project through a protected review-management action port that the Host builds. It acts as the person on this machine, with origin `management`, and lets through only the platform approval actions `project.approvals.request.read` and `project.approvals.request.decide`. A plugin cannot declare management actions (`management_actions` does not exist). A command therefore leaves exactly one action record in the call records, and no second record from a typed capability.

The web page and the management CLI and MCP each take their permissions from the real call context; there is no typed management bridge. The operator of a management decision is always the person on this machine. An identity or origin in the input grants no authority; the protected Host caller builds the origin. There is no typed channel: every service inside the Host is registered as an action.

## What exists today

Projects and the personal space start plugins through the same partition plugin host, with one instance per partition. When no project is open, global settings use the personal space's instance, and listing services loads no plugin code. Binding (`bind`), web search and source display pick only the instance in the caller's partition. When an instance stops, the Host withdraws it at once. The plugin and service IDs in the build catalog stay reserved: an installed package cannot take them.

- `@molis-ai/molis-work-contracts/platform/app-host` defines the versioned Capability, the Project reference, the Host Client and the state types.
- The Host finds a project's Runtime by `storage_key`. When several entry points connect to the same project at once, the Host calls the factory only once. Capability calls are serialized per project, and closing waits for the Runtime that is in use.
- The desktop app uses the same Host through the Web/Workbench process it starts. It creates no business Store of its own.

## Action clients and services inside the Host

Outside business entry points call the owner's actions through `ActionClient`. The CLI and the management MCP get a trusted management identity for one call through the protected platform approval management port (`project.approvals.request.read` and `project.approvals.request.decide`). A project that is registered and connected in the current Home goes to the resident Host; an explicit refusal, a cancellation or an unknown outcome does not fall back. A project that is not connected or not registered still runs in-process. The web builds the identity of the person on this machine from its protected entry point.

Project guidance belongs to the platform's project service (`projects.guidance.*`) and does not depend on Goals. Every plugin-declared action that needs a trusted decision (Goals event decisions, Goal tree approvals and third-party plugin actions included) first reads the original object version through `POST /api/project-approvals/request`, and then goes to the original action through `POST /api/project-approvals/decide`. The management CLI `review-request`/`review-decide` and the management MCP `molis_work_v1_review_request`/`molis_work_v1_review_decide` use the same decision service. The entry point fixes the person, the project and the origin of the operation; the transaction checks the original approval rule and the business version. The platform stores the decision, and the owner of the action writes the original business result in the same transaction.

`POST /api/runtime/overview/read` accepts `kinds`, `cursor` and `page_size`. A null `next_cursor` ends the listing. Scheduled runs and background work follow the cursor through the whole authorized index. The personal task panel offers the next page on demand.

## Scope of the single writer

Within one Local Host instance, each project storage key has exactly one Store/Coordinator Runtime. Several local entry points may inject this Host explicitly and share it. When the Host closes and is created again, the facts are restored from SQLite.

Execution happens only in the resident Web Host. In one Home, exactly one process holds the Agent run lock; other processes, such as stdio MCP, forward through the local action gateway (see "Serial queue and concurrency declarations" below). The typed Host Client itself is an in-process implementation; there is no standalone daemon and no Unix socket discovery. The CLI and the management MCP use the protected resident management gateway for projects that are registered and connected in the current Home. Only when a project is not connected or not registered do they open the Host in-process through the same composition.

## Lifecycle, language scope and error exits

- If the same storage key is mapped to a different `project_id`, the Host refuses to connect.
- Registering a Capability ID and version twice, or calling one that is not registered, gives a clear error.
- Closing a project Runtime waits for its current users to leave, then closes the Store.
- **What the process keeps for each Home** is in one container, `apps/local-host/src/home-tables.ts`, not in module-level maps keyed by some spelling of the Home's path. Every table of a Home is found by the Home's real path in the disk's letter case, which is also the path the partition hosts, their platform services and library pools build their files from. A table lives as long as the Home's Host (the default): the Host's last close step (`releaseHomeStorageOwner`) releases and drops them, so a Home opened again starts with none of the last Host's services, grants or connections, and another Home's tables are never touched. Only what other entries on the machine share with a Host outlives it (`lifetime: "process"`): the owners a project deletion clears, the connector registry, folder grants, the membership epoch and the permission service used without a Host (user decision 2026-12-21). Subscriptions (`homeListeners`) and operations under way leave with their subscriber or operation, never with a Host. Bounded caches stay where they are.
- **A Home's web core does not listen.** `SpaceWebSurface` has three entries: handle a request, handle an upgrade, close. The installation's one listener (`createSpaceWebServer`) hands it what it receives and passes itself as `WebServerOptions.listener`, so what the core says about its own address is that listener's. A single Home on a listener of its own, for a test or a script, is `singleHomeWebServer`; its listener stops with the core, whether the core or its Host closes first. What a core attaches (its browser, desktop and terminal sockets, the Assistant's background work, the deletion sweep) takes `WebCoreAttachments`: the upgrades, and a signal that the core closed.
- **Language scope per request, one error translation at the exits**: the language of a request comes from `languages.json` (`zh`, `en`, `ja`, and N languages later). At the HTTP, SSE and WS exits and at the assistant/Prologue boundary, the Host gives people words in the request's language: first the key the error carries, then `common.error.*` by error code, and last a generic sentence. It keeps `details` and the copyable Diagnostic ID (`call_id`). It never passes a raw `PrologueErrorCode`, an AJV path or a local path to the front end. When an action input does not match its contract, the kernel attaches the shared sentence `common.input-mismatch.<rule>` with the field name and the bounds to the failure, and the exit says in the current language which field is wrong and why.

## Serial queue and concurrency declarations

Calls that are not concurrent run in order within one project (and at Home level), which keeps transactions and their handling in order. The cost: while a handler waits for a model or an outside service, every other operation of that project waits in line. After 20 seconds the Host log records `project_queue_held`, with the action, the project and the number of seconds.

- An action that waits for a model or an outside service, and afterwards only merges its writes locally (or writes no local state), declares `scheduling: "concurrent"` and runs beside the queue.
- A capability that waits for an Agent turn declares `operation: "query"` with `scheduling: "concurrent"`.
- A concurrent action does not hold the queue. A serial action it calls waits for its turn like any other call and cannot jump ahead while the queue is held. Only a call nested inside a call that already holds the queue runs directly on that queue (waiting behind its own parent would deadlock). The Home-level queue works the same way. A scene run (`runScene`) is a step of the call that triggered it and takes that call's place: a judgment that waits for a model inside a concurrent action does not hold the queue.
- After the model returns, a concurrent action calls `beforeEffect()` first and then writes, with a three-way merge against its baseline (concurrency on this machine is not refused by a single-person CAS). A call that was cancelled, revoked or disabled writes nothing more. (When Coding starts a turn, it waits for the model to write the history digest; whether the model succeeds or fails, it calls `beforeEffect()` before it starts the turn: `writeHistoryDigest`.)
- When a concurrent action waits for a judgment on its caller's behalf, it judges only what this call itself produced. It does not drain the shared pending-judgment queue for other producers; otherwise it would judge other people's items with this caller's identity. (Feed's workflow ingestion uses `FeedApplication.ingestItemJudged`, a trial run of rules uses `evaluateItems`, and putting items into Inbox uses `flushPendingInboxJudgments` limited to those items.)
- A caller cannot claim to be concurrent: concurrency is read from the descriptor registered with the action.
- In one Home, exactly one execution process holds the Agent run lock. Other processes (stdio MCP and the like) forward through the action gateway to the resident Web Host.

## In this repository

### Host wiring

Project commands no longer take a Coordinator or availability from `withProject`. The management MCP and the CLI (`molis-work v1`) go through the protected review-management action port the Host builds: `bindStandaloneReviewActions` and `residentManagementActions` in `apps/local-host/src/management-action-client.ts`. The former `goal-callers.ts` and the seven Goals commands hardcoded in the CLI are removed. The call chain is chain 8 in `docs/system/CALL-CHAINS.md`. `withScope` only keeps the Runtime open until the response completes. It does not expose the Store and does not put the whole callback into the serial queue; internal named invokes still run in their original queue. The Host registers action providers and no longer registers the retired Goals typed bridge.

Goals' project initialization, Goal creation, guidance, structure proposals and event decisions all consume the actions of Goals, their owner. Coding calls Goals' five plugin actions, by action id and version, for directories, agreements, status, progress and receipts. Goals' contract is in `plugins/native/goals/src/contract/`, and Coding declares the fields it uses in place. The four former typed dependencies are removed. Four restricted reads and writes require the built-in instance the Host is currently running; generated plugins are still refused. Plugin development goes through `developInPrivateHost` on an isolated Host; no typed development capability is registered. The consumers and the retirement of the in-Host services were checked during the anti-corruption work.

`PartitionPluginHost` starts the plugins of projects and of the personal space. `IntegrationRegistry` records the running declarations and the instances of each partition.

`packages/kernel` provides the provider-neutral `CapabilityRegistry`. It only registers, finds and calls; it stores no business facts.

Assembly points: `apps/local-host/src/local-host.ts` (Runtime discovery, the serial queue, action registration and calls), `project-host.ts` (`MolisWorkLocalHost`: the project Runtime, system actions, plugin preparation, Agent services) and `web-composition.ts` (composition of the Web entry). The Store and the Coordinator are created only here; Web, CLI and MCP do not build their own. The Web's Feed scheduler reuses the Store the Host has already opened and does not create a second writer for a project.

`MolisWorkLocalHost.withProject` is the private resource port of Host assembly and reuses the same Runtime; it grants no right to make business calls. `LocalHostProjectClient.invoke` is kept for services inside the Host, such as Agent, scheduling and workspace, and must not bring back the retired Goals protocol. `tests/typed-registry-inventory.test.ts` compares a full assembly with an assembly without a workspace and asserts that the assembled Host registers no typed entry. The health check still forbids new typed definitions and registrations.

The Runtime project entry also consumes the bounded public catalog application through `RuntimeProjectCatalogProvider.withCatalog`. That scope covers composing the asynchronous result and closes the original catalog on success and on failure. It is not an execution bus for arbitrary names, and it creates no second project Store. `RuntimeProjectConnection` only keeps the current process's connection cache. When the Session identity changes, the old connection becomes invalid; recovery stays a read-only resolve plus a retry with the same idempotency key, and it never writes a binding itself. The Local Host composes the original Desktop/Registry APIs separately for Panel aliases and native Session links. The Host recognizes the original error for a missing Panel and hides no other error.

Language in Host code: `web-locale.ts` supplies the request-scoped language from `languages.json`. Backend services must not add a binary `zh`/`en` branch, a fixed `Intl.DateTimeFormat("zh-CN")` or `.toLocaleString("en-US")`, a hardcoded Chinese enumeration comma `.join("、")` or a fixed `accept-language: zh-CN`. The exits are `web-http.ts` and each route that answers directly. Never modify the upstream snapshot in `horizontal/account/src/upstream/`.

The 20-second queue warning goes through the Host log (`packages/host-base/src/host-log.ts`). The guardrail `tests/action-model-scheduling.test.ts` requires every action that declares `model:invoke` to declare `scheduling: "concurrent"`; each exception is listed with its reason.

### Existing in-Host services and their production consumers

| Family | Current production calls or declarations | Boundary |
| --- | --- | --- |
| Agent `agent.*` | Coding's `routes.ts`, `delegation-dispatch.ts`, `background-state.ts`; the Manifest declarations of Coding, Plugin Studio and Schedule; the Characters Host provider `characters-host.ts` (Characters is not a plugin; its runtime list and actions are read through the `charactersCatalog` port the composition root provides, not through actions) | Registration is in `horizontal/agent-host/src/capability-registration.ts` and the Host's `agent-host-composition.ts`. All of them are actions for plugins only that need no permission; identity comes only from the call context, and Coding calls them through `services.actions`. No typed entries remain. The assistant consumes its Agent service port directly, which does not make it a typed client. |
| Project workspace and settings reads | The Manifests and routes/actions of Coding and Git; Plugin Studio's Manifest; the settings consumption in `web-project-platform-routes.ts` (project workspace) | Registered only when a workspace port is configured. All five in this group (two workspace, three settings) have action metadata; neither reads nor writes belong to the typed channel. A call through the old client also goes from the typed entry to the action. |
| Git review preparation and results | Git's Manifest and `actions.ts` | The Host assembles the four existing read and prepare services; actual Git writes still go through review. |
| Writer directory and integration | Coding's Manifest and `routes.ts` | The Host gives the directory, preparation and integration to the current project's original workspace and accepts no identity of another chosen project. |

This table comes from a check of the current production references and call sites. `tests/typed-registry-inventory.test.ts` also compares the actual registrations of a full Host and of a Host without a workspace. A Manifest declaration in the table does not by itself prove that the call runs.

### Source partitions and placement rules

`apps/local-host/src` is partitioned by file-name prefix, with no new subdirectories (moving everything would change only paths, not responsibilities, and would break many test references):

| Prefix / directory | What goes there |
| --- | --- |
| `local-host.ts`, `project-host.ts`, `project-*`, `managed-project-*`, `catalog-*` | Runtime, project lifecycle, project database and catalog |
| `action-*`, `mcp-*`, `scene-configuration-actions.ts`, `local-owner-permissions.ts` | The Host side of the unified action service: system actions, grants, call records, the MCP gateway and catalog |
| `<plugin>-actions.ts`, `<plugin>-native-plugin-http.ts` | The old assembly for build-time composition. None are left (`APPROVED_BUILD_TIME_EXCEPTIONS` in `tests/builtin-plugin-assembly-gate.test.ts` is empty; the last one, `alchemist-native-plugin-http.ts`, was removed together with the old Alchemist). **Do not add new ones**: a new built-in plugin is assembled through the Plugin Runtime (a supervisor entry in `project-plugins.ts`), its HTTP is declared in the Manifest and mounted under `/api/plugins/<plugin_id>/`, and the Host gets no `<plugin>-native-plugin-http.ts` or `<plugin>-actions.ts` for it. Business rules stay in the plugin package. `artifact-actions.ts` and `artifact-library-http.ts` are files of the platform's Artifacts library, not of a plugin; the HTTP file is named after its platform role. |
| `project-plugin-stages.ts` | Finds, by declaration, the install and contribution that a stage, a side panel or a settings page belongs to, and binds the current read-only query. The shell delivers only a position description. After the browser mounts it, the page module draws the content. See [Plugin pages](../system/CALL-CHAINS.md#plugin-pages) |
| `characters-host.ts`, `characters-http.ts` | Characters is not a plugin; the Host provides it itself. `characters-host.ts` registers the Characters action provider (`charactersActionProvider`) for each project. It also holds the two functions the Agent Host calls when a turn opens: `resolveRoleCharacter` (takes the current content for this turn) and `readCurrentRole` (before dispatch, rechecks the owner, project, member and original, and refuses once the Character is removed or deleted). `handleCharactersHttp` in `characters-http.ts` is the gate for the addresses (`/api/platform/characters/…`) of the two Characters pages (“Settings › Characters” and “Project settings › Characters”); `web-request.ts` forwards to it, and each address calls one Characters action as the person. The assistant's Character picker (`GET /api/assistant/characters`) does not read Artifacts library records either: `assistantRoleCatalog` in `assistant/assistant-characters.ts` calls `characters.roles.list` with the person's action client (the originals, this project's Characters, the two layers of defaults and the Character in effect, all in one read), and calls `characters.roles.resolve` when a new piece of work has no choice of its own. The assistant and Coding hand over only stable references; when the turn starts, the Agent Host reads this turn's content through the two Host functions above and rechecks who owns the Character (`roleResolvers` in `assistant-http.ts`). The Host imports no plugin's types for the assistant |
| `connectors/`, `integration-registry.ts` | Service connections, credentials and OAuth; registering and calling, per partition, the service capabilities that plugins provide |
| `agent-*`, `system-agent-service.ts`, `prologue-inference-host.ts`, `host-complete-text.ts`, `configured-models.ts` | Agent Host assembly, Home inference binding, model choice |
| `web-*` | The Web entry: request routing, page view projections, settings pages |
| `installer/`, `plugin-builder/`, `judgment-rules-http/` | Self-contained subsystems |

**What the Host's parts share below its services lives in [`packages/host-base`](../../packages/host-base/README.md)** (`@molis-ai/molis-work-host-base`, split out in `62-4B-2e`): the Host log, the Host's error codes, the two doors to a public address, page sessions and socket authority, the control-token comparison, the request's language scope and error wording. A part of the Host that becomes a package of its own takes these from there, never from `@molis-ai/molis-work-app-local-host`. The package imports no Workbench code: the Workbench's words and languages reach it through `providePlatformText`, which the Host's text tools (`ui-text-provider.ts`) call when they load, and the Host's entry loads them. A test that imports Host modules one by one instead of through the entry imports `tests/fixtures/host-text-tools.ts` (or `host-text-tools-source.ts` when it runs the Host from its source). The Workbench's own language helpers bound to the request (`resolveWebLocale`, `localeSetCookie`, `renderLocaleSwitch`) stay in `web-locale.ts`.

Put a new file under the matching prefix in the table above. A new plugin's business logic and routes live in its own package (its HTTP is declared in the Manifest). Do not create a `<plugin>-actions.ts` or `<plugin>-native-plugin-http.ts` in the Host. Built-in plugins are packed into standard code packages by `scripts/build-builtin-plugins.mjs` under `dist/preinstalled-plugins/` and listed in `preinstalled.json` ([`skills/molis-plugin-dev/host.md`](../../skills/molis-plugin-dev/host.md)).

### Verification

```bash
node scripts/run-tests.mjs tests/local-host.test.ts
pnpm workspace:check
pnpm boundary:check
pnpm typecheck
```

Run the full suite on GitHub Actions.

`tests/local-host.test.ts` pins concurrent discovery, serial capabilities, identity conflicts, several entry points (CLI, MCP, Workbench), idempotent results, a single open, recovery after a restart, and that old entry points cannot construct a Store or Coordinator directly.
