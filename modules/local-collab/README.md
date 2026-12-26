# Local collaboration

Workspace registration: `goal-reorg-f2`.

The desktop Host embeds this module for local discussion, device identity and project continuity. The local server CLI composes the same public entry point.

## Local start

After building with Node 24, run this in the repository root:

```sh
pnpm build
node dist/cli/main.js server serve --state /absolute/server-state --config /absolute/projects.json --host-home /absolute/molis-home
```

The existing desktop Host must already be running. `projects.json` explicitly lists the projects and fixed artifact versions that may be transferred. The desktop does not yet connect work item progress, so when exporting artifacts keep `item_ids` empty and do not fill in a private database path:

```json
{"projects":[{"id":"EXISTING_PROJECT_ID","title":"项目接续","item_ids":[],"artifacts":[{"version_uuid":"EXISTING_VERSION_UUID"}]}]}
```

Open the continuity page address printed at startup. You can set a numeric `port` at the top level of `projects.json`, or override it with `--port`; 0 lets the system assign one. The service reads the Host's current address from `--host-home`, and an explicitly passed `--host-url` takes precedence. Connect the first device with the one-time code in `connect.json` in the state directory (valid for 10 minutes). The file permission is 0600, and the code is not written to logs. A restart generates a new code. Every start follows the current projects.json: removing a project withdraws every device member's access to that project and voids old invitations; adding it back restores only the owner, and the former members must be invited again. Later devices of the same person pair through “Connect another device”. A project invitation creates or reuses another member and grants only the permissions for the named project.

`/im` is the group chat under the same service, and it uses the same member identity and device cookie. Different state databases use different cookie names, and the same database keeps its name across restarts. Several ports on the same browser domain do not overwrite each other's identity. Closing a device stops that device's SSE and cancels cross-device requests that are still waiting. Project access is rechecked on every read, before every operation and before every return; a fact that has already happened is not disguised as one that never happened because of a revoke.

## First grant and withdrawal

Project access and the Host action grant are both required. An invitation grants no Host permission implicitly. Each member's client is `runtime:cross-device:<member-id>`, and it uses only the platform's base continuity action `CONTINUITY_BASE_ACTIONS` (`artifacts.read`); the service core is not coupled to a specific business plugin (BLIND-25).

Withdrawing project access on the web page immediately blocks the continuity entry, cancels waiting requests and closes the event stream. The control token must not be sent to a phone, and this machine's Host must not be exposed to the public internet.

## Continuity and assets

The local desktop remains the source of truth. The page reads only the fixed artifact versions that were explicitly selected. It returns no private history or Home, and it is not coupled to the Goals progress call (BLIND-25). A sign-out, a session expiry or a revoke event clears the page, the code and anything waiting to be sent. An asset that was downloaded under a grant cannot be taken back remotely. The first open still needs a network, and no PWA with offline install is provided.

## Using assets on another device

“Save work assets” exports only the selected fixed Artifact content, the source identity, the plugin dependencies and the continuity summary of the target. A fixed version belongs to its owner alone, so a project that has selected one takes no invitation to another member (`im.continuity.private_artifact`), and a member who joined before gets no answer from it. The owner's own devices still read it. The asset package format is `molis-work-assets` version 2. Each version carries its own body (JSON; a body that is not JSON, such as an image a plugin stores itself, carries its bytes as base64; an imported file's original over 6 MB is carried together with the body), and the digest and size are recorded as they are. A single version over 96 MiB, a version that would take the package past 256 MiB, and a version whose body cannot be read at export time carry no body and record only the reason; the page tells the person about each one. After a restore these versions show as unavailable. File paths and credentials are not exported.

```sh
node dist/cli/main.js server restore --bundle /absolute/molis-work-assets.json --destination /absolute/new-molis-home
node dist/cli/main.js server read-assets --destination /absolute/new-molis-home --project SOURCE_PROJECT_ID
```

restore uses the original Catalog, the LocalHost public project database and the Artifacts owner to create a formal project in the new Home and register the fixed artifacts. Only a version 2 asset package is accepted. Every body is first checked against its recorded digest and size (JSON in its normalized form); if they do not match, the whole package is refused and nothing is created. The Artifacts library stores the bodies itself in the target project (owner `system.artifacts`), the producer is recorded as it was, and nothing is written into the producer's own store. Version numbers are kept, and body ids are computed from the target project and the version, so a retry is the same write; on a failure, bodies that were put in but have no row pointing at them are released. The original project id is kept as `source_project_id`, and the target project uses an independent restore id that the Catalog supports. The mapping is saved before creation, and a retry continues with the same target project. You can keep reading through that Home's formal Artifact browser. When a plugin is missing, the original body is still kept and becomes readable once the plugin is installed. Importing the same version again does not register it again, and a content conflict or a digest mismatch is refused. The reminders printed by the command line are in the language of the target Home. The target moves only the continuity summary (`continuity/<source-project-id>.json`); it does not rebuild the full execution history, permissions or completed acceptance. While it is still connected to the original project, the original goal can still be operated. A first restore that fails may leave an empty project container, and you can fix the problem and retry.

## Phone on the local network

By default it binds only the numeric loopback. A real phone must use an explicit HTTPS entry on the same trusted network:

```sh
node dist/cli/main.js server serve --state /absolute/server-state --config /absolute/projects.json --host-home /absolute/molis-home --hostname LAN_ADDRESS --port PORT --origin https://LAN_ADDRESS:PORT --cert /absolute/cert.pem --key /absolute/key.pem
```

The certificate must be trusted by the device, and the tool does not bypass certificate warnings. No service was bought, nothing was deployed publicly and no private account was connected. This turn's browser and narrow-screen checks are not a real phone acceptance.

## Embedding in an existing desktop

`createServerRequestHandler(options, getOrigin)` and `startServer(options)` share the protection logic. The desktop owner mounts the handler only on the `/im*` and `/continuity*` routes and passes in the real origin that the Host verified. `createLocalCollabService` encapsulates the SQLite connection (internal `openServerDatabase`) and composes `Identity`, `ServerEvents`, `ContinuityService`, `createImDomain`, `transaction()`, and `serverOptions()`. `ActionFactory` is injected by a trusted adapter with a stable member identity, exact action refs, permission rechecks and a cancel signal; the browser provides no actor/grant.

`ServerEvents.append` writes the event inside the domain transaction, and `notify()` runs after the transaction succeeds. SSE sends `ready`/`change`/`revoked`, supports Last-Event-ID, and calls `events.close()` when the service closes. This event stream is a refresh hint; project read results still come from the business owner.

## Verification

```sh
node --import tsx --test tests/cross-device-continuity.test.ts tests/cross-device-http.test.ts
node --import tsx --test tests/im-domain.test.ts
node --import tsx --test tests/cross-device-client.test.ts tests/cross-device-launcher.test.ts
node --import tsx modules/local-collab/tooling/continuity-demo.mts /tmp/molis-continuity-isolated-qa
```

The QA tool writes only to a dedicated subdirectory of the system temp directory. Before it starts it checks the real ancestor path, and it refuses the real Home and links that point outside the temp directory. The QA process always uses the temp Home's file key; it does not read the person's keychain or reuse an encryption key from the environment. Build the public packages first, then run the commands above; you can add `--port 0` to use a free port. The tool creates and reads members through the public owner entry, registers fixed artifacts by the current source, title and media type, and reuses the original members and business facts after a restart. The `lose-next-response` file is read only by this tool, to drop a response after the real progress has been committed. A retry with the original key checks the receipt first and does not write another progress entry. This fault entry does not exist in the product HTTP. W2-18-CONTINUITY-QA-01 in `tests/cross-device-launcher.test.ts` actually starts this command and checks the retry and the restart. For the verification status and handoff see `specs/archive/bp-delivery-parallel/work-items/cross-device-team/verification.md`.

## Development requirements

- Owns: the shared identity, devices, project access, HTTP/SSE and continuity receipts, and the group chat (IM) domain (`src/im`). It is a business feature in use that will keep iterating, so it is checked by the Module rules and does not count as a platform package (decision item 4 of 2026-10-08).
- Does not own: Goal or Artifact facts, model execution, a standalone App launcher.
- Errors belong to `im`: device identity, continuity and transport use `im.identity.*`, `im.continuity.*` and `im.server.*` respectively, and the group chat keeps `im.*`. A refusal that comes from Goals or the Host keeps the original provider's error code. Historical persisted codes were handled once in anti-corruption maintenance 8 and are not rewritten on read.
- Public entry: `@molis-ai/molis-work-module-local-collab` (`src/index.ts`, exported through `dist`; do not import into `src/`); contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-plugin-sdk` (the HTTP exit of the shared errors). Direction: a Module depends only on contracts and platform packages, not on horizontal services, Apps or plugins ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) sections 1 and 2).
- Invariants:
  - A Home's discussions belong to one owner. A request that holds the control token and has no member session is that owner (`projectOwners`, used by `apps/local-host/src/im-server.ts`): the owner of the project or, for a project nobody has opened before, of the first one registered. The Host tells the mount which account is signed in to the workbench. Then that person is the owner whatever member the browser's session was for, the first owner of all is made under the account's name, and in the account's own space the owner is renamed with the account; in the device's space, which every account on it shares, nobody is renamed. With no account signed in, a session that already has a member keeps it. An id or a name from the browser is never accepted as proof. An invited member owns nothing here, so they are never recognised as the owner and cannot register a project once there is one. Only a Home with no owner yet and nobody signed in asks for a name; one whose projects were all deleted for good has none again, and starts over.
  - A member's session lasts 30 days from its last use (`Identity.renew`, at most once a day). An expired or revoked session is never renewed, nor is one used by another site or another local port.
  - Project access is rechecked on every read, before every operation and before every return. A fact that has already happened is not disguised as one that never happened because of a revoke.
  - The control token is not sent to a phone, and this machine's Host is not exposed to the public internet. The token file permission is 0600, and it is not written to logs.
  - The page projects the selected goal field by field and returns no full agreement, no private history and no Home.
  - A phone can only record progress, the next step and the person taking over. It submits no user decision, starts no Agent and completes no Goal automatically. Final idempotency belongs to the Goal's business transaction.
  - A selected Artifact is its owner's own: while a project has one selected, no other member is invited to it, and none reads its page or its asset package.
  - The `mw_*` and `im_*` tables are read and written only by this package. The Host's IM mount (`apps/local-host/src/im-server.ts`) and the `apps/desktop/src/server.ts` launcher use `createLocalCollabService` and the methods of `Identity` and `ContinuityService` (`roleOf`, `hasMember`, `memberAccess`, `projectOwner`, `projectOwners`, `closeProjectsExcept`) and write no SQL (`scripts/gates/table-owners.mjs`).
  - Deleting a project for good removes everything this database keeps of it, the right to reach it included, in one transaction (`src/forget-project.ts`). A table that comes to keep something of a discussion is cleared there too: `tests/im-local-project.test.ts` looks through every table.
  - A conclusion is an ordinary message whose version and sources are committed with it (`src/im/conclusions.ts`). Two revisions of one version are both kept, the later one numbered next; only the member who recorded a conclusion may revise it.
  - Words quoted from outside the chat are kept in a table of their own with where they came from (`src/im/excerpts.ts`), so a library from before opens and goes on as it was. A response returns the words alone. The Host proves each source when it is sent and answers later what may be read of it.
  - The ordered object references of a discussion message are committed together with the original message. A reference or a forward reads along the relation of the original message. An ordinary message response does not project object references. For the protected read and send of project objects, the workbench Host rechecks together the person's session, the IM project owner and the group that is currently accessible. The message facts are still stored and read by this package.
  - The Home discussion database `{home}/server/server.sqlite` is the current baseline v1. It is the person's content and is registered by `homeStores()` ([HOME-DATA](../../docs/system/HOME-DATA.md)). An ordinary uninstall keeps it, and only an explicit purge clears it. When the path, version or clearing rules change, update the registration and the release CHECKLIST together. An invitation stores only SHA-256, and the receipt contains no token/path/url. A safe GET does not generate or replace one. An explicit generate/replace and a replay both check the current owner first, and an older receipt does not reactivate an old token. Before 1.0 an old Home is simply wiped and the current database is rebuilt, and no migration or conversion tool runs.
- Build before running: `pnpm --filter @molis-ai/molis-work-module-local-collab run build`; if you changed the source or a shared dependency, run `pnpm build` in the repository root first.
- Run after a change: `node scripts/run-tests.mjs tests/cross-device-continuity.test.ts tests/cross-device-http.test.ts tests/cross-device-launcher.test.ts tests/im-domain.test.ts tests/im-local-project.test.ts tests/server-database-baseline.test.ts tests/security-invariants-im-invites.test.ts`
- Related handbooks: [docs/platform/STORAGE-AND-EXCHANGE.md](../../docs/platform/STORAGE-AND-EXCHANGE.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
