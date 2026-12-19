# Local app assembly center

`@molis-ai/molis-work-app-local-host` is the only composition root of Molis Work on this machine. It assembles the databases, the business Modules, the horizontal services, the plugins, the action catalog, the installer and the Web / MCP gateways into one local-first product (it currently assembles 60 internal workspace dependencies; see [package.json](package.json)). When the CLI, MCP, the workbench and the desktop shell perform real business operations, they all obtain the assembled capabilities from here.

## Core responsibilities and architecture boundaries

### 1. One execution process per Home and the storage baseline (`C-11` / `C-12`)

- **One execution process**: a Home has one resident execution process at a time. Before it opens business databases, plugins and background services, it takes the exclusive write lock `agent-runtime/.molis-runtime-owner.db` through [src/home-storage-lifetime.ts](src/home-storage-lifetime.ts) (`acquireHomeOwner`). Other entries (the CLI, stdio MCP) forward to the resident Host through `LocalActionGatewayClient`. When the connection is lost, offline, or the outcome is unknown, they never fall back to opening the database locally and never resend automatically.
- **Clean v1 idempotent baseline**: every business database opens with `WAL + synchronous=NORMAL` and idempotent `CREATE TABLE IF NOT EXISTS`. Before 1.0 there is zero migration, no compatibility on read, no runtime `user_version` refusal of a wrong version, and no dormant upgrade chain.
- **Unified storage layout**:
  - Home-level data all lands in `home/home.db` (registered as `HOME_BLOCKS` in [src/home-stores.ts](src/home-stores.ts): `home`, `observation`, `search`, `sync`; it includes the unified permission table `permission_grants` and the plugin install tables `HOME_PLUGIN_RUNTIME_HOME_TABLES`). It is no longer split into several scattered standalone Home databases.
  - A stateful plugin declares `databases.partition`, and opens its own WAL partition database `<partition>/libraries/<plugin_uuid>.db` lazily by `(plugin_uuid, partition)` (the plugin's private KV `plugin_private_values` and the home page overview projection `molis_overview_rows` are stored in the same database; `databases.home` and `databases.project` no longer exist).
  - The partition folder of the personal space is `projects/personal/`. An external code package can be installed into the personal space (the install confirmation sheet states explicitly "Runs in all your projects").
  - A plugin's private file folder is strictly isolated in `<root>/plugin-files/<plugin_uuid>/` (`owner_files`), and does not intersect with `libraries/<plugin_uuid>.db`. It uses `0600/0700` permissions, and every read and write uses `O_NOFOLLOW` / `fstat` to prevent escape through links (`C-03`).
  - Each Home data path is registered only once, by its owner, through `homeStores()`. Project deletion cleans up owner by owner by receipt through `ProjectDeletionService` and `ProjectDeletedHooks`.

### 2. A unified plugin host and security isolation (`C-02` / `C-09` / `C-10`)

- **`ExtensionHost` tiered by `local_access` (macOS + Linux, ratified in A9)**: built-in plugins, Studio plugins and externally installed code packages share the same `PartitionPluginHost` ([src/partition-plugin-host.ts](src/partition-plugin-host.ts)) and the `ExtensionHost` extension processes isolated by `local_access` permission tier (at most 4 processes, [src/extension-host/launch.ts](src/extension-host/launch.ts)). All use the same `execution: "sandbox"` and a lazily loaded `srcdoc` iframe (running in-process only for test fixtures).
- **One UUID identity and zero runtime signatures**: a plugin is identified by its unique `plugin_uuid` and its package digest. There is no plugin version number, no runtime or install-time signature check, and no in-place upgrade or rollback engine. An upgrade is treated as installing a plugin with a new UUID (the optional `supersedes` migrates the predecessor's data, read-only).
- **Action providers and zero private plugin paths**: the action provider id of every plugin is the bare `plugin_id` (`resolveActionProviderId`). Host and platform code must not hardcode a specific plugin name, a private registration hook or a detour.

### 3. The unified permission service and cross-space rules (`C-01`–`C-12`)

- **One permission owner**: [src/permission-host.ts](src/permission-host.ts) hangs on `MolisWorkLocalHost.permissions`, persisted underneath in `permission_grants` of `home/home.db`. It is the only `UnifiedPermissionService` instance in the repository (never exposed to plugins; never build a parallel `*-authority.ts` persistence table).
- **Long-lived by default, and acting counts as granting**: unless the person explicitly picks "this time only" or revokes (which triggers `onRevoked` at once and zero later business writes, `C-09`), a grant is long-lived by default. **Disabling and uninstalling only remove the runtime registration and never clear the long-lived grants of the `UnifiedPermissionService`**; reinstalling the same UUID continues smoothly.
- **Same-scope cross-action default allow and the A2 exception**: inside one enabled partition, ordinary reads and ordinary writes between plugins, tools, Skills and MCP pass by default (`scope_default`). **Exception (A2 `U-01`)**: when another plugin in the same partition reads Feed entries of an external private account, it must explicitly declare the Feed read permission and does not go through `scope_default`.
- **A light two-layer directory model**: [src/directory-access.ts](src/directory-access.ts) stores the project folder "read-only / read-write" switch in the project partition as `dir:write:<workspace_id>`. A folder that the operating system has authorized is readable by default; a read-only folder refuses writes and starts no process (`C-03`).
- **The cross-space special case of the personal space**: ordinary project spaces are isolated from each other by default. Only the personal space can, in its space settings, explicitly tick which project spaces it may access; this lands in the unified permission service and supports immediate revocation.

### 4. Web sessions, the internal gateway and MCP (`C-01` / `C-02` / `C-11`)

- **An 8-hour sliding page session**: [src/web-sessions.ts](src/web-sessions.ts) issues an HttpOnly transport session bound to the exact Origin and the space revision. After a legal request passes, the expiry moves to `now + 8h` (a refused request does not extend it), with no hard cap on total length. An active SSE stream, terminal or AI task counts as in use. Signing out, switching accounts or revoking permission invalidates it at once and aborts the calls in flight. Each session, and the scope of the local control credential, holds at most 256 plugin page and text grants. When the account token expires naturally, the local space stays usable (only cloud sync, team online and account management pause). Only an active withdrawal leaves the space, and the local data is kept in full.
- **One internal gateway**: [src/action-gateway.ts](src/action-gateway.ts), [src/action-gateway-http.ts](src/action-gateway-http.ts) and [src/resident-host-request.ts](src/resident-host-request.ts) carry `/api/internal/action-service`. It accepts only numeric loopback HTTP (`127.0.0.1`), refuses redirects, enforces the control token, Origin/CSRF and the consistency of `x-molis-work-operation`, and binds `4173` through `selectAvailableHostPort` (on a conflict it moves on to `4174–4199` and writes `run/endpoint.json`).
- **The Molis Work MCP server and `workspace_default`**: [src/mcp-server.ts](src/mcp-server.ts) composes the platform connection/management entry and the authorized action catalog, and supports `binding_scope: "workspace_default"` (default binding of the catalog and automatic resolution). Production stdio MCP forwards through the internal gateway to the resident Host, and tool parameters must not override the trusted identity.
- **The MCP outbound connection pool and process-group cleanup**: `src/connectors/mcp-transport.ts` isolates its connection pool by `(Home, connection, project, principal, delegated plugin, fingerprint)` (`C-02`/`C-11`). On POSIX it starts stdio child processes in their own process group and ends the whole group on close or revoke (`C-09`). One HTTP MCP message is hard-limited to 16 MiB (`L5`, against OOM).

### 5. Model settings, the refresh bus and Home backup

- **Model settings and the secret boundary (`C-02` / A2 `U-03`)**: [src/model-provider-setup.ts](src/model-provider-setup.ts) manages the model provider configuration and the connectivity probe (`probeModel`). The original secret moves with the address only when the person changes the address of one exclusive model configuration by hand in the settings page (a shared secret refuses to move). When the runtime switches to a fallback model, the start secret is reused only for a strictly same origin. **An AI or a non-human plugin must never change a model address or create a paid image-generation endpoint (A2 `U-03`)**. Local models (Ollama / LM Studio) support the no-key mode (`auth_mode: "none"`).
- **One multiplexed SSE refresh bus**: `GET /api/events` pushes `platform` (`appearance`, `sync`, `connections`) and `invalidate(target)` frames scoped precisely to a partition. Every live stream and every replay re-checks the session, the account, the partition and the activation state. The `search` topic notifies the search index to refresh synchronously when a change commits. The home page "Background tasks" and "Scheduled runs" read only the `molis_overview_rows` of each partition and do not wake a sleeping partition.
- **Liveness of a collaborative project**: a live room authorized through the page keeps the project running during the handshake and while connected. When the page or the project closes, the room is cancelled at once. After the connection ends, the existing idle period is counted from that moment, which leaves time for automatic reconnection.
- When a live room receives an explicit revocation of a member or a seat, it stops sending and receiving and immediately asks the current account's team scope to re-check permissions. Only when the re-check confirms the revocation does it start the existing retirement of the team replica and the recovery of drafts.
- **Home hot backup and offline restore**: [src/home-backup.ts](src/home-backup.ts) provides the online snapshot (`home.snapshot`) and the offline restore (`molis-work home restore`, which requires the single-Home write lock and checks `home_directory`, `space_id`, link-free paths and hashes, and supports only `home {snapshot,restore,originals}`). A restore swaps the snapshot back in; the files swapped out stay in `<Home>/restore-originals-<op>/` and are cleaned with `home originals --remove`.
- **Central account assembly**: `src/account-host.ts`, `src/account-auth-http.ts` and `src/account-callback-http.ts` assemble `horizontal/account` (the contract follows the Auth upstream). For details see the [central account service](../../docs/horizontal/account.md).
- The installation opens a team Home only after Work confirms the signed-in member's seat. The Home path includes both the member's personal-space ID and the tenant space ID. Leaving the Home retires its page proofs, network sessions, and storage connections. A confirmed membership or seat revocation fences the replica before retirement and recovers saved drafts to the same member's personal Shelf before removal.

### Public material extraction

[src/material-extraction.ts](src/material-extraction.ts) implements `contracts/services/materials`. In a bounded worker it extracts text from UTF-8 / HTML / PDF / DOCX / ZIP; native PDF/OCR belongs to `native/materials`. On cancel or timeout it ends the worker at once and cleans the temporary files. [src/material-web.ts](src/material-web.ts) handles explicit web fetches and public-network material reads. It pins the IP on every hop, strictly blocks the internal network and cloud metadata (`C-04`), and follows the system HTTP(S) proxy and `NO_PROXY` (see [Network access](../../docs/platform/NETWORK.en.md)). Public web search all goes through the platform's default `WebSearchReader` and the one outbound channel `anysearch-transport.ts`.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production calls use the package name; the links below help you locate the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/project-host.ts](src/project-host.ts) | Project runtime instance assembly |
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
| [src/directory-access.ts](src/directory-access.ts) | Reading and writing the project folder "read-only / read-write" switch |
| [src/partition-plugin-host.ts](src/partition-plugin-host.ts) | The plugin host that runs per partition, and opening the standalone WAL partition databases |
| [src/extension-host/launch.ts](src/extension-host/launch.ts) | Starting and isolating a single extension process (macOS + Linux) |
| [src/action-gateway.ts](src/action-gateway.ts), [src/action-gateway-http.ts](src/action-gateway-http.ts) | The one internal gateway `/api/internal/action-service` |
| [src/web-sessions.ts](src/web-sessions.ts) | The 8-hour sliding page session and the CSRF / page quota guard |
| [src/home-backup.ts](src/home-backup.ts) | Home online snapshot and offline restore |
| [src/project-deletion-service.ts](src/project-deletion-service.ts) | Project deletion receipts and the coordination of cleanup by each data owner |
| [src/model-provider-setup.ts](src/model-provider-setup.ts) | Saving a model provider, the connectivity probe and the same-origin rule for exclusive secrets |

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
- Public entry: `@molis-ai/molis-work-app-local-host` (`src/index.ts`, exported through `dist`, with no deep imports into `src/`); contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: composition root: assembles the registered packages as listed in `package.json`, and does only assembly and IO, with no business rules. For the direction see the [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1.
- Invariants:
  - One execution process and the single-Home write lock (`C-12`): before it initializes business databases, plugins and background services, it must take the exclusive lock `agent-runtime/.molis-runtime-owner.db` through `acquireHomeOwner`. Other processes forward to the resident Host; on a failure or an unknown outcome they do not fall back to opening the database directly and do not replay automatically.
  - Clean v1 storage and partition isolation (`C-11`): Home-level tables all land in `home/home.db` (`HOME_BLOCKS`). A stateful plugin lands in `<partition>/libraries/<plugin_uuid>.db` by `(plugin_uuid, partition)` (the personal space is at `projects/personal/`), with idempotent table creation and no refusal by version. A plugin's private files are strictly isolated in `plugin-files/<plugin_uuid>/` and refuse link escapes (`C-03`).
  - The one permission service and `C-09` zero later writes: `MolisWorkLocalHost.permissions` is the only `UnifiedPermissionService`. Grants are long-lived by default. Disabling or uninstalling only removes the runtime registration and triggers `onRevoked`, and never clears a long-lived grant. After a cancel, a revoke or a disable there are zero business writes (except the three closed exceptions registered in `SECURITY-INVARIANTS.md`: `S-35`/`S-95`/`S-18`). Cross-action calls in the same partition pass by default, but a Feed entry of an external private account needs the Feed read permission declared explicitly (A2 `U-01`).
  - One plugin system and zero special cases: built-in plugins, Studio plugins and externally installed code packages go through the same tiered isolation system of `ExtensionHost` (macOS + Linux, at most 4 processes, A9), the same `srcdoc` frame and the same bare `plugin_id` action catalog, with no runtime signature and no plugin version number. Platform code must not hardcode a plugin name or a private registration hook. Developer mode turns on the component board only through `MOLIS_WORK_DEVELOPER_MODE=1`.
  - Secret and model boundary (`C-02` / A2 `U-03`): secrets stay in `SecretStore` and the native keychain, and never enter a page, a model or a log. A model URL can rebind a secret only when the person changes an exclusive configuration in the settings page. A fallback model reuses a secret only for a strictly same origin. A non-human plugin must never change an address or create a paid image-generation endpoint.
  - Gateway and session security (`C-01` / `C-04`): the internal gateway `/api/internal/action-service` accepts only numeric loopback HTTP and forbids redirects. A Web session renews on an 8-hour slide and is bound to the Origin, the space revision and a 256-page quota. Public-network fetches pin the IP on every hop and block the internal network and cloud metadata. The Molis Work MCP server supports `workspace_default`, and tool input must not forge a trusted identity.
  - One exit for actions and errors: platform HTTP exits map the status code by `ActionError.kind` through the SDK `actionErrorResponse` and attach a traceable `call_id`. A plugin call re-checks the live grant and cancellation through `beforeEffect()`. The reply language comes from the protected `AgentStartAuthority.reply_language` and is not read from request input.
  - One refresh bus and no business quotas: state changes are pushed through `GET /api/events` as precisely scoped `invalidate(target)`, with no hardcoded polling or global reload. Home backup restore follows the snapshot (`home-backup.ts`, keeping only `home {snapshot,restore,originals}`). All `L5` technical guardrails guard only the 16 physical / DoS floors (the observation layer keeps only a rolling cleanup of 64 MiB / 90 days, with no hard daily cap of 20,000 entries).
- Run after a change: `node scripts/run-tests.mjs tests/local-host.test.ts tests/local-host-actions.test.ts tests/local-host-queue-scope.test.ts tests/action-before-effect.test.ts tests/action-gateway.test.ts tests/action-error-model.test.ts tests/security-invariants-home-storage-host.test.ts tests/security-invariants-home-backup.test.ts tests/security-invariants-partition-isolation.test.ts tests/security-invariants-web-sessions.test.ts tests/security-invariants-plugin-pages.test.ts tests/security-invariants-gateway.test.ts tests/security-invariants-plugin-project-database.test.ts tests/security-invariants-plugin-owner-files.test.ts tests/security-invariants-home-overview.test.ts tests/project-deletion-service.test.ts tests/project-deletion-owners.test.ts tests/model-first-setup-http.test.ts tests/connector-mcp.test.ts tests/anysearch-single-owner.test.ts tests/runtime-plugin-http-discovery.test.ts tests/verify-release-versions.test.ts tests/material-recent-uses.test.ts`
- Extra tests for account and space assembly changes: `node scripts/run-tests.mjs tests/account-client.test.ts tests/account-session.test.ts tests/security-invariants-account-host.test.ts tests/space-ownership.test.ts tests/personal-auth.test.ts`
- Related handbooks: [docs/platform/LOCAL-HOST.md](../../docs/platform/LOCAL-HOST.md), [docs/system/HOME-DATA.md](../../docs/system/HOME-DATA.md), [docs/system/SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md), [docs/platform/PROLOGUE-AI.md](../../docs/platform/PROLOGUE-AI.md), [specs/action-architecture/spec.md](../../specs/action-architecture/spec.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
