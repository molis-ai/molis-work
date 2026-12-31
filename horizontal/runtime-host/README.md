# Terminal process adapter

Starting, attaching to, writing to, resizing and ending a local terminal (PTY) process all go through public ports, so product use cases are not tied to one process implementation. The Home also finds local programs only through the one `resolveLocalExecutable()` here. The Codex session adapter and routes were deleted when Sessions went offline.

Package name: `@molis-ai/molis-work-service-runtime-host`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

The Host's terminal socket calls `MolisWorkPtyHost` to manage terminal processes. The Goal terminal panel and the workspace terminal start their commands through it.

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production callers use the package name or the subpaths declared in package.json; the links below are for locating the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/adapters/terminal-pty.ts](src/adapters/terminal-pty.ts) | PTY lifecycle and terminal environment |
| [src/login-environment.ts](src/login-environment.ts) | The login shell environment, read once |
| [src/service-environment.ts](src/service-environment.ts) | What the local service takes of the person's own setup as it starts |
| [src/local-executable.ts](src/local-executable.ts) | Local program lookup `resolveLocalExecutable()` and this machine's PATH separator `LOCAL_SEARCH_PATH_SYNTAX`. The C-06 environment variable list and the inheritable environment are in the contract `@molis-ai/molis-work-contracts/platform/local-process` (for how each launch site uses them, see the handbook's "Base environment") |

To see how it is assembled, read the existing caller [apps/local-host/src/pty-socket.ts](../../apps/local-host/src/pty-socket.ts).

## Integration and boundaries

A Runtime process and a Molis Work Session are different identities. This package does not create Goals and does not link sessions. The native terminal depends on node-pty and an available local command.

Workspace dependencies: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`. For the other runtime dependencies see [package.json](package.json).

## Local development

Run the commands below in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For first-time setup, run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-service-runtime-host typecheck
pnpm --filter @molis-ai/molis-work-service-runtime-host build
```

Examples of existing behavior and regressions: [runtime-host.test.ts](../../tests/runtime-host.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/runtime-host.test.ts
```

Read the inputs and assertions in the test to see how to attach, what results come back and the error branches.

## Development requirements

- Owns: starting, attaching to, writing to, resizing, ending and limited replay of local terminal (PTY) processes; resolving a program name to the local file to run (terminals, plugin terminal recipes, external sessions and the Molis Work CLI share this one place).
- Does not own: Goals, Sessions, working folders, conversation lineage, Artifacts.
- Public entry: `@molis-ai/molis-work-service-runtime-host` (`src/index.ts`, exported through `dist`; do not import into `src/`); contract `@molis-ai/molis-work-contracts/services/runtime-host`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base` (the proxy choice, the Host log and ending a program with what it started); for third-party dependencies see `package.json`. Direction: it depends only on the contract, the Host base and the adapter ports in the same directory, and decides no business state ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - After a terminal process exits, its handles must be cleaned up; `killAll` ends every process; the replay buffer has an upper limit.
  - A panel recognizes only its current process. After an old process is stopped by `kill` or replaced by a restart, its later output does not enter replay, is not forwarded to the panel, and its exit is not reported.
  - The `MOLIS_WORK_*` variables in a terminal environment come only from the few the caller gives in `env`. Anything exported by the person's login shell configuration (secrets, storage backends, test switches and so on) is never carried in, for every terminal (S-103, RAC-2564 in `tests/security-invariants-plugin-terminal-launch.test.ts`; the test supplies the login environment, so it runs on CI all the same).
  - This package and the launch sites that use it find local programs the platform starts on the person's behalf with `resolveLocalExecutable(name, searchPath)` (C-06; commands the person types in the terminal themselves do not go through it). An absolute path is accepted only for an ordinary executable file. A bare name is looked up only in the absolute directories of the search path the caller gives; `.`, empty segments and relative segments are always skipped. A relative path, or a name containing `/`, `\` or NUL, finds nothing. Terminal recipes and local role execution use `localSearchPath()` (the absolute segments of the person's toolchains, the login shell's PATH and the system paths; it waits until the login environment has been read, so programs installed only on the login PATH are found after a cold start). External sessions and the Molis Work CLI use `hostSearchPath()` (the Host's own PATH first, then the directories of `localSearchPath()`; status reads use the non-waiting `hostSearchPathNow()`). `MOLIS_WORK_LOCAL_TOOLS_PATH` (`HOST_SEARCH_PATH_ENV`) pins it, for isolated trials and tests.
  - Launch sites share one list of environment variable names in the contract `platform/local-process` (C-06), in two groups. `launch` (the interpreter or loader executes or loads given code as soon as it starts: `LD_*`, `DYLD_*`, `NODE_OPTIONS`, `BASH_ENV`, `JAVA_TOOL_OPTIONS`, `PYTHONPATH` and so on): the caller cannot set them, and inherited ones are removed. `redirect` (configuration, home directories or wrapper programs that point a toolchain elsewhere: `GIT_CONFIG_*`, `CARGO_HOME`, `RUSTC_WRAPPER`, the six npm/pnpm settings, the `HOME`/`USERPROFILE`/`APPDATA`/`XDG_*` home and config directories and so on): the caller cannot set them, and inherited ones pass through as the person set them (2026-12-03 user rulings in the pre-release contract-changes log; distinct from Decisions 95 and 96 in the roadmap). Search paths and settings that are read only when a program needs them (`NODE_PATH`, `CLASSPATH`, `JAVA_HOME`, `NODE_EXTRA_CA_CERTS`) are in neither group. A terminal's login environment is carried as it is (user decision 2026-12-03); only the terminal's clean list is removed (the host app's own environment, the whole JavaScript runtime family, and `CLAUDE*`, `CODEX_*`, `PNPM_*`, `NODE_EXTRA_CA_CERTS` named on line 51 of the C-06 spec; these last four pass through only along the login environment, and what the caller gives is removed by the clean list). Variables the caller gives are refused in both groups, and a caller-given `PATH` keeps only its absolute segments. A local MCP declaration is refused by runtime prefix as a family (the user ruled the same day to keep the whole class unsettable). Programs whose command and arguments the platform hardcodes use `hostChildEnvironment()` (it removes only `MOLIS_WORK_*`, `*_SECRET` and the model provider keys the Host itself reads). Programs whose command or variables the caller can influence use `inheritableEnvironment()` (which also removes the `launch` group and relative `PATH` segments). For the base environment of each place, see the handbook's "Base environment" table.
  - The login shell environment is read once in the background when the terminal host is built, and does not block the Host. A successful read is kept until the process ends. A failed read (no shell, a slow configuration, a non-zero exit) is not kept, and the next terminal reads again. A terminal opened before the read finishes uses a minimal environment and the default PATH; `localSearchPath()` first waits for this read to finish.
  - Nothing outside imports this package's `src/**`; this package imports neither the Web Server nor any business Store.
- Run after a change: `node scripts/run-tests.mjs tests/runtime-host.test.ts tests/desktop-tui.test.ts`
- Related handbooks: [docs/horizontal/runtime-host.md](../../docs/horizontal/runtime-host.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration notes](../../docs/horizontal/runtime-host.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)

The notes above track the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.
