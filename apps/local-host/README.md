# Local app assembly center

`@molis-ai/molis-work-app-local-host` is the only composition root of Molis Work on this machine. It assembles the databases, the business Modules, the horizontal services, the plugins, the action catalog, the installer and the Web / MCP gateways into one local-first product (see [package.json](package.json)). When the CLI, MCP, the workbench and the desktop shell perform real business operations, they all obtain the assembled capabilities from here.

## Core responsibilities and architecture boundaries

### 1. Single-owner Home & Clean v1 storage (`C-11` / `C-12`)

- **One execution process**: [src/home-storage-lifetime.ts](src/home-storage-lifetime.ts) (`acquireHomeOwner`) acquires the exclusive `agent-runtime/.molis-runtime-owner.db` lock before opening stores or plugins. CLI and stdio MCP forward to the resident Host via `LocalActionGatewayClient` with no local DB fallback or auto-resend on unknown outcomes.
- **Clean v1 & unified layout**: every database uses `WAL + synchronous=NORMAL` and idempotent `CREATE TABLE IF NOT EXISTS` (no pre-1.0 migration; `catalog_meta` checks `CATALOG_SCHEMA_VERSION = 1` via `assertCurrentCatalog`/`sqliteVersionRefusal`). Home data lands in `home/home.db` (`HOME_BLOCKS` in [src/home-stores.ts](src/home-stores.ts): `home`, `observation`, `search`, `sync`, `permission_grants`, `HOME_PLUGIN_RUNTIME_HOME_TABLES`). Stateful plugins open `<partition>/libraries/<plugin_uuid>.db` lazily (including `plugin_private_values` and `molis_overview_rows`; personal space lives at `projects/personal/`, where external packages may install with explicit notice "Runs in all your projects"). Private files live in `<root>/plugin-files/<plugin_uuid>/` (`0600/0700`, `O_NOFOLLOW`/`fstat`, `C-03`). Each path registers once via `homeStores()`; project deletion runs owner-by-owner through `ProjectDeletionService` and `ProjectDeletedHooks`.

### 2. Unified plugin host & permissions (`C-01`–`C-12`)

- **Tiered `ExtensionHost` (A9, macOS + Linux)**: built-in, Studio, and external plugins all run through `PartitionPluginHost` ([src/partition-plugin-host.ts](src/partition-plugin-host.ts)) and up to 4 `local_access`-tiered extension processes ([src/extension-host/launch.ts](src/extension-host/launch.ts)) with `execution: "sandbox"`, lazy `srcdoc` iframes, UUID + digest identity (zero versions/runtime signatures; a breaking upgrade from elsewhere = new UUID + optional read-only `supersedes`; a plugin the person changes stays the same one, decision 150), and bare `plugin_id` action providers (`resolveActionProviderId`).
- **Unified permissions**: [src/permission-host.ts](src/permission-host.ts) exposes the sole `UnifiedPermissionService` (`MolisWorkLocalHost.permissions`, stored in `home/home.db`). Grants are long-lived by default; `disable`/`uninstall` never clear them and trigger `onRevoked` with zero later writes (`C-09`). Same-partition calls default-allow (`scope_default`) except external-private Feed reads, which require explicit Feed read permission (A2 `U-01`). [src/directory-access.ts](src/directory-access.ts) stores per-project folder write mode (`dir:write:<workspace_id>`; read-only folders refuse writes and process launches, `C-03`). Only the personal space may opt into accessing specific projects via space settings.

### 3. Web sessions, internal gateway & MCP (`C-01` / `C-02` / `C-11`)

- **Web sessions**: [`packages/host-base/src/web-sessions.ts`](../../packages/host-base/src/web-sessions.ts) issues Origin- and revision-bound HttpOnly sessions sliding by 8 h per accepted request (active SSE/terminal/AI keeps it alive; max 256 plugin page/text grants per session and control scope). Natural account token expiry pauses cloud/team features only while keeping local space usable; sign-out, account switch, or revocation aborts in-flight calls immediately.
- **Internal gateway & MCP**: [src/action-gateway.ts](src/action-gateway.ts), [src/action-gateway-http.ts](src/action-gateway-http.ts), and [src/resident-host-request.ts](src/resident-host-request.ts) serve `/api/internal/action-service` on numeric `127.0.0.1` (`4173–4199` via `selectAvailableHostPort`, written to `run/endpoint.json`), refusing redirects and checking control token, Origin/CSRF, and `x-molis-work-operation`. [src/mcp-server.ts](src/mcp-server.ts) exposes the Molis Work MCP server (`binding_scope: "workspace_default"`), forwarding stdio MCP through the gateway without trusting tool-supplied identity. Outbound MCP sessions ([`horizontal/connectors/src/mcp-transport.ts`](../../horizontal/connectors/src/mcp-transport.ts)) pool by `(Home, connection, project, principal, delegated plugin, fingerprint)` over Prologue's single MCP client ([`horizontal/agent-host/src/adapters/mcp-client.ts`](../../horizontal/agent-host/src/adapters/mcp-client.ts)), killing local child trees on close/revoke/exit and capping one MCP message at 16 Mi chars (`L5`).

### 4. Models, refresh bus, backup, account & materials

- **Models (`C-02` / A2 `U-03`)**: [`horizontal/models`](../../horizontal/models/README.md) (`src/model-provider-setup.ts`) handles provider setup and `probeModel`; exclusive secrets move with URL only on manual settings edits, fallback reuses secrets strictly same-origin, Ollama/LM Studio support `auth_mode: "none"`, and non-human plugins/AI can never change model URLs or create paid image endpoints.
- **SSE bus & collaborative liveness**: `GET /api/events` streams scoped `platform` and `invalidate(target)` frames (re-checking session/account/partition/activation on stream & replay); `search` refreshes synchronously on commit, and home overview widgets read only `molis_overview_rows` without waking sleeping partitions. Authorized live rooms keep projects awake while connected, cancel immediately on close, count idle timeout after disconnect, and fence/re-check team revocation before retiring the team replica and recovering drafts to personal Shelf.
- **Backup & account**: [src/home-backup.ts](src/home-backup.ts) implements online `home.snapshot` and offline `molis-work home {restore,originals}` (requiring the single-Home lock, verifying `home_directory`/`space_id`/links/hashes, stashing displaced files in `restore-originals-<op>/`). `src/account-host.ts` assembles [`horizontal/account`](../../horizontal/account/README.md); team Homes open only after seat confirmation under `<personal-space>/<tenant-space>` and retire proofs/sessions/stores on leave.
- **Materials**: [`horizontal/materials`](../../horizontal/materials/README.md) owns reading files/pages/attachments; the Host keeps pane actions (`src/system-materials-actions.ts`), entry vouching (`src/material-entry.ts`), site readers (`src/material-site-readers.ts`), native PDF/OCR (`native/materials`), and default web search via `WebSearchReader` + `anysearch-transport.ts`.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production calls use the package name; the links below help you locate the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/project-host.ts](src/project-host.ts) | Project runtime instance assembly: the `MolisWorkLocalHost` facade; its parts are the `project-host-*.ts` files beside it, and callers take its narrow faces from [src/project-host-ports.ts](src/project-host-ports.ts) |
| [src/shelf-part.ts](src/shelf-part.ts) | Mounting and closing, with a fixed identity, of the platform part Shelf (`ShelfPart`) |
| [src/host-surfaces.ts](src/host-surfaces.ts) | Assembly of the platform frame surfaces (Plugin Studio) |
| [src/system-agent-service.ts](src/system-agent-service.ts) | The Agent/Git assembly that the Host owns |
| [src/local-host.ts](src/local-host.ts) | Host Client and the call lifecycle |
| [src/project-capabilities.ts](src/project-capabilities.ts) | Project capability binding and queue access |
| [src/web-server.ts](src/web-server.ts) | Web requests and Home assembly |
| [src/space-sync-http.ts](src/space-sync-http.ts) | The HTTP entry for account space sync and local/cloud history |
| [src/mcp-server.ts](src/mcp-server.ts) | The Molis Work MCP server assembly and action/context forwarding |
| [src/home-side.ts](src/home-side.ts) | Host and Home registration and runtime binding |
| [src/permission-host.ts](src/permission-host.ts) | The only `UnifiedPermissionService` instance (`home/home.db`) |
| [src/workspace-path-permission.ts](src/workspace-path-permission.ts) | The one question a plugin's folder entry (`services.vcs`, `services.reviews`) asks the permission service, and the one refusal it gives |
| [src/directory-access.ts](src/directory-access.ts) | Reading and writing the project folder "read-only / read-write" switch |
| [src/partition-plugin-host.ts](src/partition-plugin-host.ts) | The plugin host that runs per partition, and opening the standalone WAL partition databases |
| [src/extension-host/launch.ts](src/extension-host/launch.ts) | Starting and isolating each tiered extension process (macOS + Linux, up to 4 per `local_access` tier, A9) |
| [src/action-gateway.ts](src/action-gateway.ts), [src/action-gateway-http.ts](src/action-gateway-http.ts) | The one internal gateway `/api/internal/action-service` |
| [`packages/host-base/src/web-sessions.ts`](../../packages/host-base/src/web-sessions.ts) | The 8-hour sliding page session and the CSRF / page quota guard |
| [src/home-backup.ts](src/home-backup.ts) | Home online snapshot and offline restore |
| [src/project-deletion-service.ts](src/project-deletion-service.ts) | Project deletion receipts and the coordination of cleanup by each data owner |
| [`horizontal/models`](../../horizontal/models/README.md) (`src/model-provider-setup.ts`) | Saving a model provider, the connectivity probe and the same-origin rule for exclusive secrets |
| [src/kit-catalog.ts](src/kit-catalog.ts) | AI kit gatherer (`gatherKit`, `KIT_SYSTEM_REPORTERS`; folded from `horizontal/kit`) |
| [src/attention-owners.ts](src/attention-owners.ts) | Who keeps entries in a partition now, for [`horizontal/attention`](../../horizontal/attention/README.md): installed and on, permitted, and which file |
| [src/cli-protocol.ts](src/cli-protocol.ts) | CLI protocol parsing, dispatch, and presentation (`dispatchCli`, `cliText`; folded from `apps/cli`) |

To see how it is assembled, read the existing caller [apps/desktop/src/web-host.ts](../desktop/src/web-host.ts).

## Local development

Run in the repository root (Node.js 24+ and pnpm):

```bash
pnpm --filter @molis-ai/molis-work-app-local-host typecheck
pnpm --filter @molis-ai/molis-work-app-local-host build
```

## Development requirements

- Owns: the only composition root on this machine: databases, Modules, horizontal services, plugins, the action catalog, the installer, and the Web and MCP gateways.
- Does not own: a second business coordinator, or a shell facing the person.
- Public entry: `@molis-ai/molis-work-app-local-host` (`src/index.ts`: what the desktop, the command line and the MCP entry take) and, for tests, benches and evaluations that take one part of the Host, `@molis-ai/molis-work-app-local-host/testing` (`src/testing.ts`), both exported through `dist`, with no deep imports into `src/`; contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: composition root: assembles the registered packages as listed in `package.json`, and does only assembly and IO, with no business rules. For the direction see the [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1.
- Invariants:
  - One execution process and the single-Home write lock (`C-12`): before it initializes business databases, plugins and background services, it must take the exclusive lock `agent-runtime/.molis-runtime-owner.db` through `acquireHomeOwner`. Other processes forward to the resident Host; on a failure or an unknown outcome they do not fall back to opening the database directly and do not replay automatically.
  - Clean v1 storage and partition isolation (`C-11`): Home-level tables all land in `home/home.db` (`HOME_BLOCKS`). A stateful plugin lands in `<partition>/libraries/<plugin_uuid>.db` by `(plugin_uuid, partition)` (the personal space is at `projects/personal/`), with idempotent business table creation and no business migration refusal (`catalog.db` records `CATALOG_SCHEMA_VERSION = 1` in `catalog_meta` and `assertCurrentCatalog` refuses a mismatched version without altering the file so older binaries cannot corrupt newer catalog schemas). A plugin's private files are strictly isolated in `plugin-files/<plugin_uuid>/` and refuse link escapes (`C-03`).
  - The one permission service and `C-09` zero later writes: `MolisWorkLocalHost.permissions` is the only `UnifiedPermissionService`. Grants are long-lived by default. Disabling or uninstalling only removes the runtime registration and triggers `onRevoked`, and never clears a long-lived grant. After a cancel, a revoke or a disable there are zero business writes (except the four closed exceptions registered in `SECURITY-INVARIANTS.md`: `S-35`, `S-95`, `S-18`, and `S-subtask-stop-record`). Cross-action calls in the same partition pass by default, but a Feed entry of an external private account needs the Feed read permission declared explicitly (A2 `U-01`).
  - One plugin system and zero special cases: built-in plugins, Studio plugins and externally installed code packages go through the same tiered isolation system of `ExtensionHost` (macOS + Linux, at most 4 processes, A9), the same `srcdoc` frame and the same bare `plugin_id` action catalog, with no runtime signature and no plugin version number. Platform code must not hardcode a plugin name or a private registration hook. Developer mode turns on the component board only through `MOLIS_WORK_DEVELOPER_MODE=1`.
  - Secret and model boundary (`C-02` / A2 `U-03`): secrets stay in `SecretStore` and the native keychain, and never enter a page, a model or a log. A model URL can rebind a secret only when the person changes an exclusive configuration in the settings page. A fallback model reuses a secret only for a strictly same origin. A non-human plugin must never change an address or create a paid image-generation endpoint.
  - Gateway and session security (`C-01` / `C-04`): the internal gateway `/api/internal/action-service` accepts only numeric loopback HTTP and forbids redirects. A Web session renews on an 8-hour slide and is bound to the Origin, the space revision and a 256-page quota. Public-network fetches pin the IP on every hop and block the internal network and cloud metadata. The Molis Work MCP server supports `workspace_default`, and tool input must not forge a trusted identity.
  - One exit for actions and errors: platform HTTP exits go through `localizeActionErrorResponse` (wrapping the SDK `actionErrorResponse`), mapping the status code by `ActionError.kind`, localizing the owning dictionary text and attaching a traceable `call_id`. A plugin call re-checks the live grant and cancellation through `beforeEffect()`. The reply language comes from the protected `AgentStartAuthority.reply_language` and is not read from request input.
  - One refresh bus and no business quotas: state changes are pushed through `GET /api/events` as precisely scoped `invalidate(target)`, with no hardcoded polling or global reload. Home backup restore follows the snapshot (`home-backup.ts`, keeping only `home {snapshot,restore,originals}`). All `L5` technical guardrails guard only the 16 physical / DoS floors (the observation layer keeps only a rolling cleanup of 64 MiB / 90 days, with no hard daily cap of 20,000 entries).
- Run after a change: `node scripts/run-tests.mjs tests/local-host.test.ts tests/local-host-actions.test.ts tests/local-host-queue-scope.test.ts tests/action-before-effect.test.ts tests/action-gateway.test.ts tests/action-error-model.test.ts tests/security-invariants-home-storage-host.test.ts tests/security-invariants-home-backup.test.ts tests/security-invariants-partition-isolation.test.ts tests/security-invariants-web-sessions.test.ts tests/security-invariants-plugin-pages.test.ts tests/security-invariants-gateway.test.ts tests/security-invariants-plugin-project-database.test.ts tests/security-invariants-plugin-owner-files.test.ts tests/security-invariants-home-overview.test.ts tests/project-deletion-service.test.ts tests/project-deletion-owners.test.ts tests/model-first-setup-http.test.ts tests/connector-mcp.test.ts tests/anysearch-single-owner.test.ts tests/runtime-plugin-http-discovery.test.ts tests/verify-release-versions.test.ts tests/material-recent-uses.test.ts`
- Extra tests for account and space assembly changes: `node scripts/run-tests.mjs tests/account-client.test.ts tests/account-session.test.ts tests/security-invariants-account-host.test.ts tests/space-ownership.test.ts tests/personal-auth.test.ts`
- Related handbooks: [docs/platform/LOCAL-HOST.md](../../docs/platform/LOCAL-HOST.md), [docs/system/HOME-DATA.md](../../docs/system/HOME-DATA.md), [docs/system/SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md), [docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md), [specs/action-architecture/spec.md](../../specs/action-architecture/spec.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
