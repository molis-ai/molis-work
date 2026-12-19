# CLI command adapter

Turns terminal arguments into public Molis Work operations and prints the results in the CLI protocol. Start here when you maintain commands, argument precedence, help text or exit behavior.

Package name: `@molis-ai/molis-work-app-cli`. An internal workspace package, used through the repository build and Host assembly.

## A typical call

The root `apps/desktop/launchers/cli/main.ts` provides the start-up environment, and Local Host injects the project and install operations. `dispatchCli` ([src/dispatch.ts](src/dispatch.ts)) dispatches all public commands: `install`, `service <operation>`, `uninstall`, `plugin <operation>`, `home {snapshot,restore,originals}` and `v1 <operation>`. A project command gets a protected review management caller built by the Host (`CliManagementActions`: the person on this machine, source `management`, which allows only the platform approval actions `project.approvals.request.read` and `project.approvals.request.decide`). The CLI keeps JSON and file input parsing and error presentation; the real owner makes the state change.

For every command port (including `plugin`), a synchronous throw or an asynchronous refusal makes dispatchCli print the existing error text once and return 1. On success it keeps the port's return code and output.

`home snapshot --to <directory> [--home <source Home>] [--json]` copies the whole Home. When the Host is running, it does this online through the Host. Otherwise Local Host does it offline under the Home write lock. `home restore --from <directory> [--home <Home>] [--json]` runs offline only and requires the write lock. A restore swaps the snapshot back in, and what was swapped out stays in `<Home>/restore-originals-<op>/`. `home originals [--remove <name>] [--home <Home>] [--json]` lists or removes the backup folders that were swapped out. Arguments and same-Home storage ownership are checked before any business initialization, and no project Host is built. For scope, limits and failure handling see [CLI and development](../../docs/cli-and-development.md#home-backup-and-restore). When you change this entry, also run `tests/security-invariants-home-backup.test.ts`.

`uninstall --purge-user-data` is refused first while a live App or an offline operation holds the Home; try again after the person closes it explicitly. On success the message says the business data and secrets are cleared. The Home folder still keeps the skeleton of the original mutex lock, and the message never says the whole Home was deleted. For the exact list of what is kept and the data protection, see the [Host development requirements](../local-host/README.md).

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production calls use the package name or the subpaths declared in package.json; the links below help you locate the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/dispatch.ts](src/dispatch.ts) | dispatchCli: top-level dispatch and injected ports |
| [src/command-dispatch.ts](src/command-dispatch.ts) | Project command routing: turns a JSON payload into the input of the platform review actions `review-request` / `review-decide` |
| [src/protocol.ts](src/protocol.ts) | Argument and output protocol |

To see how it is assembled, read the existing caller [apps/local-host/src/cli-host.ts](../local-host/src/cli-host.ts).

## Integration and boundaries

Command-line sentences are looked up only by stable keys (`workbench.cli.*`). The caller installs the language catalog through `withCliText`: Local Host uses the languages the workbench has registered (`MOLIS_WORK_LOCALE` / `LC_ALL` / `LANG`, then the UI language saved in the Home). This package carries no words of its own and does not hardcode a language. When no catalog is installed (for example, a test calls `dispatchCli` directly), it prints only the key and the arguments.

This package is not a database entry. A new command should call the owner's action (through the management caller built by the Host). Avoid opening a Store in a command handler, bringing your own Host client, or building an identity yourself.

Workspace dependency: `@molis-ai/molis-work-contracts`. For the other runtime dependencies see [package.json](package.json).

## Local development

Run these commands in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For the first setup run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-app-cli typecheck
pnpm --filter @molis-ai/molis-work-app-cli build
```

Examples of existing behavior and regressions: [cli-protocol.test.ts](../../tests/cli-protocol.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/cli-protocol.test.ts
```

Read the inputs and assertions in the test to see how to integrate, and what the results and error branches look like.

## Development requirements

- Owns: terminal argument parsing, command dispatch and the CLI output protocol.
- Does not own: business decisions, the Module Store, or duplicated application rules.
- Public entry: `@molis-ai/molis-work-app-cli` (`src/index.ts`, exported through `dist`, with no deep imports into `src/`); contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: `@molis-ai/molis-work-contracts`. Direction: apps → composition root → public contracts ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - Not a database entry: a command calls only the platform protected review actions (`project.approvals.request.read`, `project.approvals.request.decide`) and never opens a Store in a handler. It does not build a caller itself: identity and source are set by the Host's protected management port. `platform-plugin-imports` keeps the CLI from importing any plugin package. The refusal cases in `tests/cli-goals-actions.test.ts` prove that going beyond the allowed actions or around the route is refused.
  - JSON and file input parsing and error presentation stay in the CLI; the real owner makes state changes.
  - Argument precedence, output format and exit codes follow `src/protocol.ts`; a change updates the protocol tests with it.
  - A project command must name the project explicitly: `--project <project ID or name>` finds the project database in this Home's catalog database (ID first; several projects with the same name are always refused, with their IDs listed), or `--db PATH` gives the path of the database directly. When both are given they must point to the same database. There is no default path: the CLI does not guess a database from the current directory. If neither is given (missing, blank, or immediately followed by another `--` flag), it reports an error before opening anything (BLIND-15).
The Local Host wiring of project management commands matches the current Home catalog read-only. A registered database runs through the resident Host (`MOLIS_WORK_WEB_URL`); an alias uses the catalog path. An unconnected or standalone database keeps in-process execution; an explicit refusal, a cancel, or an unknown outcome after sending never falls back. The `--db` option, JSON and the success stdout format stay as they are.

  Only when it actually enters the local fallback does a database inside the Home (including through a path alias) or registered in this Home take the same Home owner, released when that Host closes. While a snapshot or restore holds the Home, it is refused before the runtime opens. A standalone external database is not bound to an unrelated Home. The management entry guardrail requires an exact Home classification, the owner step first, and the original single protected action port; do not remove the guard or change it back to a fallback without an owner.

- Run after a change: `node scripts/run-tests.mjs tests/cli-protocol.test.ts tests/goal-management-identity.test.ts tests/proposal-entry-chain.test.ts tests/management-door-identity.test.ts tests/command-entry-chain.test.ts`; for Home local-fallback changes, run `node scripts/run-tests.mjs tests/cli-home-owner-entry.test.ts` as well.
- Related handbooks: [docs/cli-and-development.md](../../docs/cli-and-development.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration](../../docs/cli-and-development.md)
- [Architecture and index of the current implementation](../../docs/SSOT-MATRIX.md)


The status above tracks the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.
