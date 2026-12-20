# Local Server launcher

Contract: `@molis-ai/molis-work-contracts/platform/app-host`  
Migration: `goal-reorg-f2`

This package composes the public `@molis-ai/molis-work-module-local-collab`, the group chat UI and the existing local Action Gateway. Models and Agents are not started here. Asset recovery uses the original Catalog, the public project database of LocalHost and the Artifacts API. Management action authorization uses the original protected Host endpoint.

For the full start-up, first authorization, HTTPS phone entry, asset recovery and verification, see [Local collaboration](../../modules/local-collab/README.md).

The `@molis-ai/molis-work-app-desktop` dependency (in `apps/desktop/launchers/cli`, injected via `runServer` ports) supplies the existing `withMolisWorkProjectCatalog` adapter: it opens the one Catalog, and the call starts no desktop window or native bridge. The retired panel table is no longer created. Recovery does not copy the Catalog, does not create another artifact store, and does not initialize the full Action provider. `server` core does not depend on this package or on desktop, so the existing local-host → core embedding does not form a cycle.

An explicit local recovery creates a separate target project id. `continuity/<source-project-id>.json` stores the source mapping and the target digest. Each artifact in the configuration is selected by `version_uuid`. An asset package keeps the artifact line, its sequence on the line, the content digest and the producer. When a plugin or a source credential is missing, a hint is kept. The target history and completed acceptance are not forged as migrated.

Command results, the public entry and pairing/authorization guidance are written to stdout through the local unified output function, and JSON keeps two-space indentation. By default the first line printed on start is `Molis Work Server: <origin>/continuity`, using the public address given by `--origin`; when it is not given, the address the service computes is used. The actual bound address is a separate lifecycle diagnostic: with `MOLIS_WORK_DEBUG=server` set, the existing Host log writes one `server / listening` line to stderr, which holds only the actual bound address, the port and the TLS state. The pairing code and file paths are not logged. An EPIPE caused by the read end of a pipe closing early is ignored: the command still ends normally and serve keeps serving. Other output errors are still thrown.

The first SIGINT/SIGTERM closes the HTTP service and then the database. If one step fails, the others are still cleaned up and the process exits with 1; it logs `server / shutdown_failed` and a fixed stage name through the Host log, recording only the error name and code, never the message, stack or path. If everything succeeds, it exits with 0. Closing has no explicit timeout. A further SIGINT/SIGTERM during closing does not repeat the cleanup: the process exits at once with 130 or 143 respectively, and logs one `server / shutdown_forced` line that marks with signal and remaining_cleanup_skipped that the remaining cleanup was skipped.

## Development requirements

- Owns: the service protocol, command arguments and lifecycle without a desktop window; it receives the ports of the existing CLI composition through `runServer(args, ports)`.
- Does not own: a second model runtime, Goal or Artifact facts, or starting a desktop window.
- Public entry: `@molis-ai/molis-work-app-server` (`src/index.ts`, exported through `dist`, with no deep imports into `src/`); contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-module-local-collab`. Direction: apps → composition root → public contracts ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - Recovery does not copy the Catalog, does not create another artifact store, and does not initialize the full action provider.
  - This package does not depend on the Host or on desktop. Local authorization, gateway proof and the artifact recovery adapter stay in the Host and are injected by the product CLI.
  - The `server` core does not depend on this package or on desktop, so the local-host → core embedding stays free of cycles.
  - Artifacts are selected by version UUID. On export, the version UUID, the content digest and the producer are kept, and a hint is kept when a plugin or a source credential is missing.
  - An asset package provides no execution identity or team sharing grant: recovery uses the Host's fixed actor, and the original owner is recorded only as source metadata. A team_project is refused before the target is created, and is not silently changed to personal scope (D0002).
- Run after a change: `node scripts/run-tests.mjs tests/cross-device-continuity.test.ts tests/cross-device-launcher.test.ts tests/server-cli.test.ts`
- Related handbooks: [docs/platform/STORAGE-AND-EXCHANGE.md](../../docs/platform/STORAGE-AND-EXCHANGE.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
