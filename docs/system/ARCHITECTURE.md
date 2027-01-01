# Molis Work system architecture

Status: confirmed (F1)

Detailed contract: [`specs/archive/molis-work-architecture-reorganization/spec.md`](../../specs/archive/molis-work-architecture-reorganization/spec.md)

## 1. The structure in one sentence

The person works in the local product; Modules and plugins each keep the facts they own (one owner per fact), horizontal services do reusable technical work, platform product services carry cross-plugin product policies such as memory, placement and search, the unified action service lets pages, the assistant, workflows and MCP call actions from the same catalog, and the App assembles them. The Server stays light: it mainly handles Team identity, exchange, sync and a little Team Plugin execution, and it does not copy the local product.

```text
Desktop / Workbench / CLI / MCP (stdio MCP is forwarded through the action gateway)
              ↓
   Local Host (one resident Host per Home)
   unified action service · Plugin Runtime · Agent Host/Prologue
      ┌───────┼────────┐
   Modules  Horizontal  Plugins (each with its own private databases)
      ↓         ↓            ↓
   Storage   Adapters     Storage
(Exchange is not implemented yet; Lightweight Server has only an experimental implementation and no product entry point)
```

## 2. Product concepts

- `User` is the personal identity and the owner of Personal data.
- `Team` is the boundary for members, permissions and Team Plugin decisions.
- `Project` is the work boundary. Home-level persistent SQLite converges into **4 blocks** (`home/home.db`, `observation/observation.db`, `search/search.db`, `sync/sync.db`) plus `projects/catalog.db`, `server/server.sqlite`, one main database per partition `<partition>/molis-work.db`, and one plugin database per partition `<partition>/libraries/<plugin_uuid>.db` (WAL + `synchronous=NORMAL` throughout, idempotent `CREATE TABLE IF NOT EXISTS`); the body of a fixed asset is a write-once file under `blobs/` named by its id, registered in `asset_blobs` in `home/home.db` (`packages/storage`). Every stateful plugin declares its storage through the Manifest's `databases.partition` and is instantiated separately per `(plugin, partition)` (`databases.project`, `PARTITION_MAIN_GROUP` and `ProjectPluginPlatform` are removed); the [fact ledger](../SSOT-MATRIX.md) lists the owner for each plugin.
- `Space` is the account-level isolation boundary for local/personal assets; the "personal space" in a Home is a reserved partition built exactly like an ordinary project, stored under `projects/personal/` (`projects/personal/molis-work.db`, `projects/personal/libraries/<plugin_uuid>.db`); it is not listed as an ordinary project and cannot be renamed or deleted. External packages with code can also be installed into the personal space (the first-install confirmation sheet says plainly: "Installing in Personal Space activates this plugin across all your projects.").
- `project_id` is the only Project identity: catalog entries use it to identify a project, and the Host uses it to choose the partition's main database. Goals keeps the current Goal as a single-row record in that database. No parallel Board product concept is created.

Local plugins are installed per person by default, hold personal data and do not sync. Only after the person chooses "Share to a Team Project" inside a plugin does the plugin publish fixed artifacts as exchangeable content (generic cross-plugin Exchange in `packages/exchange` is still proposed; team spaces, per-project access grants, team workbench sync, team discussions, team memory and approval votes are implemented in `server/` and `apps/local-host`). Team Plugins running on the Server are installed and authorized by the Team's decision.

When a personal Home has no sync endpoint configured, sync is off. The Host can explicitly enable local integration testing (`http://127.0.0.1:8788`), or choose a non-loopback HTTPS source from trusted configuration. The configuration entry is in [personal-sync.ts](../../apps/local-host/src/personal-sync.ts), and the address check is in [protocol.ts](../../modules/sync-replication/src/protocol.ts). Production deployment and real two-device acceptance are still to be done; see the [personal sync requirements](../../specs/personal-cloud-sync/spec.md). Team catalog sync, per-project access control and team workbench sync are implemented in `server/` and `apps/local-host` (see [team project access](../../specs/team-collaboration/project-access.md) and [team workbench](../../specs/team-collaboration/workbench.md)); cloud Billing wiring and real multi-device acceptance remain ahead.

## 3. Five kinds of code boundary

### Module

Answers "who governs this formal fact". Each Module owns its own state, rules, Repository, Query, Command and Event. It can call another Module through a public contract, but it cannot import the other Module's implementation or query its Store.

### Horizontal Service

Answers "how this kind of technical work runs reliably". This includes scheduling and the due registry (`horizontal/scheduler`), the local terminal host (`horizontal/runtime-host`), the Agent and model runtime (`horizontal/agent-host`), language servers for project folders (`horizontal/code-intelligence`), the Home's DevTools-driven browser and surface driver (`horizontal/browser`), computer use through the native helper (`horizontal/computer`), voice input through the native helper (`horizontal/voice`), reading files, pages and attachments (`horizontal/materials`), installing, connecting and uninstalling (`horizontal/installer`), the person's connections to outside services (`horizontal/connectors`), the models the person set up (`horizontal/models`), and the central account protocol and Host session adapter (`horizontal/account`). A horizontal service may keep technical state such as cursor, lease and retry, but it does not own or decide the business results of plugins or Modules; cross-plugin product policy belongs to the next kind.

### Platform product services

Answers "who governs cross-plugin product behavior in one place". The catalog and ownership are in [fact ledger §6](../SSOT-MATRIX.md#6-horizontal-services-与平台产品服务). They include registered prompts and overrides (`horizontal/prompts`), memory (`horizontal/memory`), placement (`horizontal/placement`, including `PublishingService` for publishing from the personal space to projects and for the references, batch 111, decision 72), system search (`horizontal/search`), project knowledge (`horizontal/knowledge`), presentation composition (`horizontal/surfaces`), the mainline service (`horizontal/mainline`: reading the work line, and reads and commands for the background task list, since batch 32), Home appearance (`horizontal/appearance`), observation and collection (`horizontal/observation`), end-to-end evaluation (`horizontal/evaluation`), external sessions (`horizontal/sessions`), blueprints (`horizontal/blueprints`), notifications (`horizontal/notifications`), what waits on the person (`horizontal/attention`), the person's own assistant (`horizontal/assistant`), and project approvals and trusted decisions (`horizontal/permissions`). The former standalone package `horizontal/home` is retired; the evidence hold ledger (`horizontal/evidence`) was merged into `packages/storage` in `SLIM-05` (`home/home.db` `evidence_holds`); person settings (`horizontal/person-settings`) and project automation recommendations (`horizontal/automation-recommender`) were merged into the Host's `apps/local-host/src/{person-settings,automation-recommender}/` in `BLIND-28`; the AI kit catalog gatherer (`horizontal/kit`) was merged into `apps/local-host/src/kit-catalog.ts` in Phase 2C B-01; contextual ranking is `contextual/ranking.ts` in `apps/local-host`, beside its transport. These services may hold cross-plugin policy (what may be remembered, where an object is placed, how search results are aggregated by the caller's permissions, how presentation is composed by position and object, how AI kits are computed on the fly, how appearance is chosen and restored to the default, what to show the person first in a context), and they may keep their own mechanism records, such as memory switches and candidates, placement links and sources, a search index that can be deleted and rebuilt, the read scopes and filing decisions of external sessions, project automation recommendation preferences, platform trusted decisions and project approval rules. But they own no business facts: object facts are always read from their owner, and policy never rewrites the facts of plugins or Modules or decides business results for them. What they offer is registered as system actions in the same action catalog. Contextual ranking is currently the only exception: it serves only the workbench's own selection bar and has only the workbench's HTTP transport (`/api/contextual/*`); preparing input and reporting signals go through the caller's own actions; the judgment only ranks and never executes (a day-to-day trade-off from 2026-10-10; removal condition: when the assistant, workflows, MCP or plugins need contextual recommendations, make it a read-only system action and change the HTTP route to call that action). Code locations stay where they are for now: the services above are under `horizontal/`, and contextual ranking is in `apps/local-host/src/contextual/` (its purity rules are in [package boundaries](PACKAGE-BOUNDARIES.md) §6, guarded by review).

The workbench also has two [entries built into the platform](../../apps/local-host/src/platform-sync-catalog.ts). Plugin Studio (`horizontal/plugin-studio`) is a specialized Coding Agent + soft Advanced Settings + a physically isolated Isolated Test Sandbox; it owns personal drafts and build output (`projects/personal/plugin-files/plugin-studio/`), and the standard plugin packages it produces go through the unified plugin UUID install, long-lived permissions and the `ExtensionHost` run mechanism (zero runtime signatures and no plugin version numbers). The Shelf (`modules/shelf`) starts with the Home, holds personal materials and copies, and can always be opened from the workbench. Both are registered by the platform and need no install in a project.

### Plugin

Answers "what is the complete capability the person installs or opens". Official built-in plugins, plugins made on this machine, packages generated by Studio and external third-party packages share the same SDK, separate WAL partition databases, a unique plugin UUID identity, `ExtensionHost` extension processes isolated by `local_access` permission tier (at most 4 processes, and one more, apart, while a plugin is tried on a copy of what the person keeps, `copiesExtensionHost`; `execution: "sandbox"`, ratified after the fact by A9) and `srcdoc` iframes (zero runtime signatures and version numbers; only the display layer may carry an official label). One plugin can declare services, sources, actions, settings and pages in its Manifest. The Host opens entry points according to the declarations and finds the matching source or search implementation by `integration_id`. A plugin consumes only public contracts and does not depend on another plugin's implementation.

### App

Answers "in which process and UI these capabilities are assembled". The App is the composition root and owns no Module business rules.

## 4. Key call rules

- Query: call the target Module's public Query API, which returns a strongly typed read model.
- Command: call the target Module's public Command API; only the owner can change its own formal facts.
- Event: the owner publishes through the Durable Outbox after its transaction commits successfully; consumers must be idempotent.
- Cross-module relations: the Context Ledger keeps ObjectRef and ContextEdge; no joins across Stores.
- Exchange between plugins: a fixed version people want to keep is saved by the plugin that produced it (`services.fixedVersions`, types declared in `artifacts.produces`), and the Artifacts library only lists references; data handed to another plugin is a process item (`process_items.produces`), and immediate queries and operations go through the unified action catalog.
- Technical execution: a Module or plugin calls a Horizontal Capability and decides the business state after it receives the Receipt.
- UI: the Workbench calls Capabilities through the Host Client and UI Host, and does not access SQLite, Node-only implementations or Tauri commands directly.

Normal calls do not need to go through a unified message bus. Only sync events, retries, offline recovery and cross-process communication use the Durable Outbox / transport; in-process Query/Command calls go through typed APIs.

For the eight main chains (UI, MCP, assistant and Agent, plugin lifecycle, background, search and placement, memory, CLI and install/upgrade), the owner, input and output, permissions, errors and events of each step are in [call chains](CALL-CHAINS.md); the registered exceptions are in its §10.

## 5. Goals and artifacts

Goals is a built-in plugin and owns the facts of Goals; the Artifacts library (`modules/artifacts`) owns the index rows and references of artifacts, while a body belongs to the plugin that produced it or to the Artifacts library itself; the Host assembles the platform action provider, and the workbench's artifact UI consumes it through actions. Neither is the backbone for other plugins' content.

- A Goal expresses a result to keep pushing forward and to accept.
- An artifact expresses a fixed version people want to keep and reference; it can be saved, versioned, shared and replayed; its types are declared in `artifacts.produces` in the plugin's Manifest. A fixed version is saved by the plugin that produced it, and the Artifacts library only lists references; files the person imports and versions restored from a work asset package are saved by the Artifacts library itself.
- References use only `version_uuid`; the version ordinal is assigned by the platform and used only for grouping and display; plugins do not increment version numbers themselves.
- Whether an artifact type can be consumed is decided by `artifact_type_id + schema_version`; the producer's identity is used only for source auditing.
- When the receiving end has no matching plugin, the Server can still store and forward the opaque payload; it is interpreted once a compatible consumer is installed (Team exchange is not implemented yet).

Local Goal work currently uses one event protocol. Goals keeps intents, notes, type versions, reports, current agreements, relations and bounded tree proposals, and decides the completion effect of an explicit close-out; platform-level trusted decisions by the person and project approval rules belong to `horizontal/permissions`, project guidance to `modules/projects`, and requirements, evidence and item-by-item acceptance to `modules/acceptance` (**acceptance evidence has no tiers**: it shows truthfully who reported it, what ran and what the result was, with no three-tier threshold); Goals is only a consumer and no longer uses the terminal (decision 77). Native Goals composes the use cases and the UI, the Host provides the bound project, the Session identity and same-database transactions, and MCP/Web do not compute work state separately. Ordinary records do not require a plan first.

The old Claim/Run/Evidence/Review, together with their history tables, migrations and display, are deleted; Goal history is the event record plus the Goals log. Runtime processes and terminals are handled by `horizontal/runtime-host` and the plugin service `services.terminal`. The old Sessions plugin is retired; the [external session service](../../horizontal/sessions/README.md) provides discovery and reading of approved sources (one switch grants access, and `@session` brings in the redacted body on demand), and lets the person send to a session, stop it, hand it over and follow it. The [handbook](../horizontal/sessions.md) gives the support level of each source; what is still missing is in [BL-177](../../specs/backlog/BL-177.md). The current call contracts are in [Goals](../modules/goals.md) and [Runtime](../runtime.md). The parts of the former `modules/governance-collaboration` that belong to Goal tree proposals were merged into `plugins/native/goals` (platform approvals and trusted decisions now live separately in `horizontal/permissions`); see [Governance & Collaboration](../modules/governance-collaboration.md).

## 6. Local and Server

### Local

The formal local entry points of the desktop, the browser workbench, the CLI and MCP all land on the same resident Local Host and do not go through the experimental headless server command (`apps/desktop/src/server.ts`, folded from `apps/server`). Runtime Host is an execution service role, not an alias of that server command.

The Local Host is where the person actually works; it composes the full set of Modules, horizontal services, platform product services, Plugin Runtime, Storage and Adapters. Desktop, Workbench, CLI and MCP share the same Host capabilities and do not each keep their own business state.

AP2 delivered the embedded Local Host: the typed Capability/Client Contract, the Kernel registry, a single Runtime reused per Project, and unified compatible assembly for Web/CLI/MCP. The typed channel and the Kernel's typed registration were AP2's shape at the time, and R8 deleted them: capabilities are now registered only as actions through `registerAction`, into the same action catalog. One Home has only one resident Host (the Web service), and it holds execution; stdio MCP, the command line and other processes forward to it through the local action gateway (`/api/internal/action-service`, the resident Host's only internal address; admin operations, connection tools, installing plugins from the command line, online snapshots and account connections all go through it, dispatched by the request body's `operation`). Detailed boundaries are in [`LOCAL-HOST.md`](../platform/LOCAL-HOST.md).

AP4 moved Desktop's launch recipe, Panel lifecycle, Capsule presentation and Tauri native adapter into `apps/desktop` (the capsule was deleted in batch 44). Desktop uses Project/context capabilities through ports and does not own the Projects Store directly; `apps/desktop/src-tauri/` keeps only release configuration. Current capabilities and the boundaries of future system notifications, Keychain and App updater are in [`DESKTOP.md`](../platform/DESKTOP.md).

### Server

Local identity, project resumption and discussion are held by `modules/local-collab`, which the desktop Host and `apps/desktop/src/server.ts` (folded from `apps/server`) assemble through its public entry points. The cloud Rust library is in `server`, and the D1 baseline in `server/migrations`. The Cloudflare event entry point, build and deployment configuration belong to `apps/sync-worker`.

The Server handles authentication and authorization, Team/Project routing, Envelope order, CAS, ACK, Cursor, Replay, Blob, Quota, Retention and audit. It understands only the official Goal/Artifact Envelopes and platform control fields; it does not interpret plugins' custom payloads, and it does not judge whether a Goal is complete.

A Server Plugin is a capability the Team decides to install; it can have its own private Store and Server entrypoint; the exchangeable results it produces still reach people locally through the Goal/Artifact contract.

## 7. UI embedding

Plugins declare views into fixed places in the workbench (slot: `navigator`, `stage`, `settings`, `island`, `side`, `home`, that is navigation, main area, settings, personal-area entry, side panel and a block on the person's home page). The Local Host provides only serializable data for pages. The browser loads the plugin's client and styles on demand inside a separate `srcdoc` isolated frame for each place, and popovers are opened inside the frame by the page they belong to. A plugin can declare views, commands, Inspectors, Slots and Embeds to the UI Host; an embedded plugin must explicitly open the Slot and the Contribution Contract it accepts. The Host controls position, lifecycle, permissions and error isolation; embedded content cannot read the Host's Store or internal components directly.

AP3 moved the stable document Shell, named Slots, mount validation, browser assets and the visual foundation into Workbench / UI Host / Design System. The cutover moved each product page into its plugin and placed cross-product UI composition under Workbench; the current implementation and boundaries are in [`UI-PLATFORM.md`](../platform/UI-PLATFORM.md).

## 8. Reliability principles

- Each business fact has only one owner and one write path.
- Writes across boundaries use local transactions, the Durable Outbox, idempotent Events, ACK/Replay and explicit compensation; no cross-device global transactions are designed.
- Secrets are kept only as safe references and never enter a Module Store, an artifact or logs.
- Pre-1.0 stage (before 1.0.0): zero compatibility, zero migration: no compatibility facade; a contract change or a retirement updates everything in place and clears every caller.
- Each change stays buildable and testable (every step can be rolled back; compatibility is never maintained by long-lived dual tracks).

### States and state machines

The public values and families of platform states come from the contracts' [vocabulary](../../packages/contracts/src/platform/state-vocabulary.ts). The fact owner maintains the transition tables and writes. Plugins declare their states in the Manifest; the SDK checks the declarations and provides transitions and a CAS interface with authorization checks. Internal states, running logs and interruption recovery records belong to the original package or the plugin database. The Runtime's fulfillment check and the install registration projection were implemented by [batch 47](../../specs/post-anticorruption-roadmap/reference/batches/47.md).

## 9. An end-to-end example

The build packs each bundled plugin into a standard plugin package, checks it with the Host's own package check, and unpacks it by package digest into `dist/preinstalled-plugins/<plugin_uuid>/<package-digest>/`; the preinstall list `preinstalled.json` lists each package's UUID, digest and Manifest. At runtime only the file in use is read. Projects and the personal space both decide membership from this list and from confirmed install records. A plugin that declares personal scope can be turned off in a single partition. In each partition, services and actions are provided by the same running instance.

Take a new Gmail email arriving in Feed as an example:

```text
The Gmail plugin's instance in Feed's partition (`plugins/official-integrations/catalog`)
→ the Local Host connection service (`horizontal/connectors`) sets up the authorized connection
→ the listener record (`ListenerHost.run`) in the Feed plugin's own partition database (`databases.partition`) saves cursor/lease
→ the Gmail Adapter produces a Signal Draft
→ the signal store in the Feed plugin (`SignalsModule`) dedupes and saves the Signal
→ `FeedApplication.ingestItem` writes to Feed's storage layer and produces a Feed Item
→ the Feed plugin shows it in the Workbench
→ after the person chooses, Feed itself records whether it was saved or ignored; adding to Inbox, promoting to a Goal and so on are Commands that the matching owners, such as Inbox and Goals, receive through actions
```

Each step changes only the facts it owns: the three steps above now all live in the Feed plugin, and each writes tables in its own storage layer (listener records, signals, items); nobody writes on anybody else's behalf. In the future, when the person shares a plugin result with a Team, Artifacts/Goals produce the Envelope, Exchange handles reliable transport, and the receiving side's local plugin then consumes the content.
