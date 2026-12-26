# Desktop app assembly

Connects the local web product to the desktop window and the menu bar icon, and provides macOS release tooling.

Package name: `@molis-ai/molis-work-app-desktop`. An internal workspace package, used through the repository build and Host assembly.

## A typical call

createDesktopWebHost injects desktop capabilities into Local Host; project catalog assembly comes from openMolisWorkProjectCatalog. The page talks to the Tauri shell through a native bridge, and business data is still reached through the public interfaces of each Module. The work capsule in the menu bar was removed in batch 44. Plugin terminals open through the platform's terminal-launch service (S-103); this package has no panel service and no launch recipe (T-148).

## Where to read the code

The public entry is [src/index.ts](src/index.ts). Production calls use the package name or the subpaths declared in package.json; the links below help you locate the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/web-host.ts](src/web-host.ts) | Desktop web Host assembly |
| [src/host-adapters.ts](src/host-adapters.ts) | Project catalog, `MolisWorkServer`, and uninstall service adapters |
| [src/server.ts](src/server.ts) | Composable headless server command and lifecycle (`runServer`, folded from `apps/server`) |

To see how it is assembled, read the existing caller [apps/desktop/launchers/web/server.ts](../../apps/desktop/launchers/web/server.ts).

## Integration and boundaries

The Tauri project, its configuration and its resources are all in this package's `src-tauri/`, and the start-up placeholder page is in `webview-placeholder/`. `tauri.conf.json` sets a strict static CSP for the placeholder page (`default-src 'none'; style-src 'self'; script-src 'none'; ...`), used together with `webview-placeholder/placeholder.css`; for dynamic pages, `S-21` is still held by the `local-host` HTTP `PAGE_CSP`. This package does not build another Goal state machine. Building the App, installing it, and Developer ID signing and notarization are different steps, and the current implementation must not be taken as proof that it is notarized or publicly released.

For this package's assembly dependencies see [package.json](package.json). The repository boundary check constrains which directions between packages are allowed.

Desktop start-up, native command dispatch and Shelf background requests first verify the HMAC response of the local service with a random challenge and the Home control secret (the port, the LaunchAgent and the CLI all prefer `4173`; if it is taken, they fall back to `4174–4199` plus `run/endpoint.json`). `main.rs` enforces a graded `S-14` IPC check on native commands. Every custom command must verify the `main` window and the exact origin of the active port. Only the 5 low-risk UI commands on an explicit allowlist (`native_set_locale`, `shelf_surface_changed`, `shelf_setup_status`, `shelf_hotkey_status`, `runtime_settings_get`) may reuse a 2.5-second health lease that is bound to the active port, the token digest and a monotonic generation. Every other write, every sensitive command and every unknown command fails closed and verifies in real time with an HMAC `/health?challenge=` check. The health patrol starts a Host again at once when the process this App started has exited. One that still runs but does not answer is given 5 minutes (`SILENT_CHILD_WAIT` in `main.rs`): it may be waiting for the person to answer the Keychain, and stopping it would lose its work and only bring the question back. A Host this App did not start is never stopped by it. When the health patrol finds that the Host recovered from a brief 4-second stall and is still the same PID, it reconnects smoothly through the front-end `molis:host-reconnected` / `molisWorkHostReconnected` without a refresh that would clear drafts (a restart with a new PID still reloads the whole page to issue a new `WebSession`). `RunEvent::ExitRequested` intercepts `⌘Q` and the tray quit, and queries `/health.active_work` in the background for at most 400 ms. If no work is running, it exits at once; it shows the native macOS `NSAlert` for confirmation only when work is running, or when the Host does not answer but its child process is still alive (`D-40` B). Background requests (`loopback_http.rs`) reuse the verified TCP connection before they send the token and the content, so an arbitrary HTTP service on the port cannot pose as this Home. The native PTY was removed; terminals still go through the workbench's WebSocket PTY. The Rust/HTTP negative cases for SYS-14 prove that the protocol refuses, and the real macOS WKWebView `S5` was measured with an isolated Home and is recorded in `SECURITY-INVARIANTS.md`. Start-up (`start_molis_work_web`) waits only for the service that the desktop itself started and that is still alive; for the wait limit see [S-14](../../docs/system/security-invariants/S-14.md). It accepts only an answer that proves itself and whose `status` is `ok`; a 503 returned while the Host is still starting is not an answer. Background requests are also sent only to a service that is `ok`.

## Product start-up and packaging

`launchers/` holds the final product start-up assembly for CLI, MCP and Web. It uses the dependencies of the root product manifest, and the root `tsconfig.json` compiles it into the original `dist/cli`, `dist/mcp` and `dist/web`. The CLI protocol lives in Local Host (`apps/local-host/src/cli-protocol.ts`), the headless server command lives in `src/server.ts`, the MCP protocol stays in `apps/mcp`, and the business assembly stays in Local Host.

The normal answers and exit codes of the CLI are owned by the original command dispatcher. An unexpected refusal outside the entry only writes to the existing Host security log and exits with 1. When Web receives SIGINT/SIGTERM, it starts closing only once. It first stops accepting connections and closes idle ones, gives the existing owner one event-loop turn to finish its streams, and then ends the remaining active HTTP connections and the sockets this service registered (including upgraded WebSockets). It exits with 0 only after HTTP/Host cleanup and the actual close callbacks of those sockets are done. If a close is refused, or is still not done within the graceful shutdown budget (13 seconds in `web_service.rs`'s `HOST_GRACEFUL_SHUTDOWN_BUDGET`, `>= 12s`), it writes a security diagnostic and exits with 1, and does not claim the remaining cleanup is done. For the matching regression through the real build entry see [desktop-entry-failures.test.ts](../../tests/desktop-entry-failures.test.ts), which includes real SSE, an authenticated PTY, unfinished requests and a comparison with a real hang.

The desktop Rust entry is `adapters/tauri/src/main.rs`, and `src-tauri/Cargo.toml` points to it. Run `pnpm desktop` in the repository root to start the development build, and `pnpm desktop:build:macos` to build the App/DMG. The latter prepares the local Runtime resources but does not install the app automatically.

The local service the desktop starts writes its output to `logs/desktop-host.log` in the Home (two rotated files, at most 5 MiB each, see `host_log.rs`). The start-up environment starts cleared (`command.env_clear()` in `runtime_env.rs`) and adds only the variables owned by the launcher plus a fixed allowlist of the app's own; the service takes the rest of the person's setup itself (`completeServiceEnvironment` in `horizontal/runtime-host`). `config/desktop.json` records "keep running after the window closes", the window position and the zoom (`desktop_config.rs`); each item is read and written on its own and is not refused by a format version number. Only one desktop runs per Home (`single_instance.rs`). `loopback_http.rs` is the only place for HTTP with the local service. For details see "What it can really do today" in [docs/platform/DESKTOP.md](../../docs/platform/DESKTOP.md).

The main window hands system file drops to WebKit's HTML5 drag and drop (`dragDropEnabled: false`), and the page's existing drop entry receives images and files. Tauri's native drag and drop must not take over and then discard the event. The native drag path of the Shelf is unchanged. The macOS screenshot floating thumbnail, Finder images and reopening after save must be verified with the real App; browser cases cannot replace that.

## Local development

Run these commands in the **repository root**, with Node.js 24+ and the pnpm the repository configures. For the first setup run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-app-desktop typecheck
pnpm --filter @molis-ai/molis-work-app-desktop build
```

Examples of existing behavior and regressions: [desktop-tui.test.ts](../../tests/desktop-tui.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/desktop-tui.test.ts
```

These tests use isolated data or injected ports. Passing Provider or desktop tests does not mean a real account connection, install or release has been accepted.

## Development requirements

When production MCP needs the Host, it starts the `bin/molis-work-web` installed in the current Home on demand. It passes only the fixed Home and the configured port, and registers no login service. The first readiness wait of Web is bounded, and it forwards only after the Home health check is authenticated. After MCP exits, the Host stays resident; the App reuses an external Host under the existing rules and does not take over its Child or owner. An MCP cancel or EOF ends only the wait and the HTTP of that request. A Web start-up failure returns a safe error code through the private fd 3. The safety limits (probe only a trusted loopback address and the fixed port, take the command only from the entry installed under the Home, an environment allowlist, and the closing of fd 3) are S-78 ([SECURITY-INVARIANTS](../../docs/system/SECURITY-INVARIANTS.md)).

Start and wait (`apps/local-host/src/mcp-resident-start.ts`): one call has a total budget of 20 seconds, a single probe takes at most 1 second, and the back-off is 250 milliseconds and can be interrupted. Within one MCP process, waits are merged by Home and origin, and the cancellation of each call does not affect the others; the start is aborted only when the last waiter leaves. A Host that already answers at the address with the right identity but is still starting is only waited for. A wrong identity, a different Home or a malformed response fails at once; it does not end that process and does not change the port. A silent listener is only re-probed within the budget, and a timeout caused by it must not be used to start a candidate. It starts only when it is sure that nothing is listening and the address is `127.0.0.1`; when the configured address is IPv6-only and not running, it returns `actions.service_unavailable`. When two MCPs see no service at the same time, each may start a candidate, and only the one that takes the Home storage ownership continues while the other exits (`storage.owner.busy` stays as the failure reason). Starting only once is not guaranteed, and no lock, PID table or lease is added. If the connection drops or the Host is replaced after a business request was sent, it never starts again or replays (`actions.delivery_unknown`); only the next new request probes again.

The exit policy is to stay resident: an MCP exit, a disconnect, or the end of a single call never stops the Host. A directly started process is not registered as a login service and is not restarted after a crash. There is no idle exit, because the last MCP disconnecting does not mean the Home is idle (the App, the schedule and background Agents may still use it). Stopping the Host goes through explicit service management; it does not end an external process by the PID that health returns.

- Owns: the composition root of the macOS product shell and the native bridge, and the CLI, MCP and Web launchers (`launchers/`).
- Does not own: business facts, Module rules, or Runtime state.
- Public entry: `@molis-ai/molis-work-app-desktop` (`src/index.ts`, exported through `dist`, with no deep imports into `src/`); contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: composition root: assembles the registered packages as listed in `package.json`, and does only assembly and IO, with no business rules. For the direction see the [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1.
- Invariants:
  - A launcher only prepares the environment and forwards: MCP stdio goes through the action gateway to the resident Web Host, and no separate executor is started.
  - It writes no business database directly. Native adapters such as the panel, the menu bar and hotkeys carry no business judgment.
  - Building, installing and signing/notarization are different steps; a passing build does not mean the app is notarized or released.
- Run after a change: `node scripts/run-tests.mjs tests/desktop-shell-bootstrap.test.ts tests/desktop-tui.test.ts tests/action-mcp-stdio.test.ts`
- Related handbooks: [docs/platform/DESKTOP.md](../../docs/platform/DESKTOP.md), [docs/platform/LOCAL-HOST.md](../../docs/platform/LOCAL-HOST.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration](../../docs/platform/DESKTOP.md)
- [Architecture and index of the current implementation](../../docs/SSOT-MATRIX.md)


The status above tracks the scope of the architecture implementation. Current behavior is defined by this package's public entry, its callers and the matching tests.
