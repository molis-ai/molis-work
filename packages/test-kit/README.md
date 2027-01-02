# Workspace test tools

Four jobs that have nothing to do with business logic. It provides the **default zero-built-in-plugin in-memory Host** from decision 85, `createIsolatedPluginHarness` (isolates single-plugin and single-module unit tests physically, loads no unrelated built-in plugin by default, so "fixing A breaks B" cannot happen, and judges calls with the Host's own code). It helps maintainers find deep imports, cross-owner implementation dependencies and dependency cycles, which protects the module boundaries after the reorganization. It gives browser tests shared code for finding Chrome, launching it and driving DevTools. It gives Host tests a client for the local Host HTTP management interface, so a test creates a project and grants an MCP client access the way a person does on the settings page, not by editing the grant file.

Package name: `@molis-ai/molis-work-test-kit`. It is an internal workspace package, used only by tests and repository scripts. Production code does not depend on it (the `production-test-kit-dependency` rule blocks that).

## A typical call

**Isolated plugin harness (decision 85)**: import `createIsolatedPluginHarness` and `IsolatedHostBoundaryError` from the root entry. It mounts only explicitly passed `plugins` (empty by default; never starts `local-host` or unrelated built-in plugins), rejects duplicate action views, enforces caller identity, availability, project scope, `audiences`, `permissions`, `owner_only`, and schemas, derives a `plugin` principal (`audience: "plugin"`, `delegated_by`) for `runtime.actions`, and gives each plugin isolated in-memory `storage`, `emit`, and `actions`. Calls to unmounted plugins without `stubs` throw `IsolatedHostBoundaryError` (`ISOLATED_HOST_CROSS_PLUGIN_DENIED`). Call `harness.reset()` between sub-tests; reserve `MolisWorkLocalHost` (`tests/fixtures/test-home.ts`) for real cross-plugin or E2E tests.

What is mounted runs on the kernel's `ActionService`, the one the app dispatches through, so declarations, callers, permissions and inputs are judged by the same code with the same error codes, and a field the input schema does not declare is dropped before the handler. These points are the harness's own:

- A plugin calling another action holds what its `permissions` list says; in the app the permission service answers.
- `ownerActorId` says who installed the plugin, for `owner_only` actions.
- An answer that does not fit its `output_schema` fails the call (`actions.output_invalid`). The app hands it on and notes it in the call log, where a test would not see it.
- It does not run the Plugin Runtime: `services` (database, storage, due times, notifications), connected accounts, the person's trusted decisions and stopping a plugin during a call need a real Host.

**Boundary rules**: `scripts/check-package-boundaries.mjs` collects imports and manifests and calls `evaluateImportBoundary`, `extractImportSpecifiers`, and `findDependencyCycles`.

**Browser (`/browser`)**: `ChromeHarness.start(dir, options)` locates Chrome via `locateTestChrome()` (`MOLIS_WORK_TEST_CHROME` first; returns `null` if absent) and exposes `ChromePage` (`evaluate`, `wait`, `click`, `fill`, `viewport`, `screenshot`, `await harness.close()`). `click`/`fill` wait up to 5 s for visible, usable, uncovered targets (`Missing`/`Unavailable`/`Covered`), re-measure shifting centers (up to 5 tries), and intercept shifted landings in the window capture phase (`armPress`/`pressLanding`/`pressReadLost`, also used by `tests/fixtures/goal-browser.ts`). Requires Chrome **>= 153** (Chrome 151 drops CDP mouse input outside the native window in emulated viewports, R-73); undelivered-input errors include version, window size, and viewport.

When a fixture supplies its own Chrome profile directory, register its synchronous removal with `registerChromeCleanup` before launch. Call the returned function after successful removal. On interruption the browser process stops before its directory is removed.

**Local Host HTTP (`/local-host-http`)**: `new LocalHostHttpClient({ origin, controlToken })` sends origin, JSON, control token, and fresh idempotency keys for writes (none on reads), capturing `fetch` at construction so later `globalThis.fetch` mocks do not intercept Host calls, and throwing `LocalHostHttpError` (`status`, `code`, message) on refusal. Helpers (`setMcpClientSwitch`, `grantMcpAction`, `revokeMcpAction`, `grantMcpActions` via `orderGrantViews`, `createProject`, `addProjectPlugin`, `readMcpActionAccess`) drive the Host's real settings routes. Host assembly stays in `tests/fixtures/test-home.ts`.

## Where to read the code

The public entry point is [src/index.ts](src/index.ts). Production calls use the package name or the subpaths declared in package.json; the links below help you find the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/boundaries.ts](src/boundaries.ts) | Import boundary and dependency cycle rules (including the direction between layers: a Module does not depend upward on Horizontal, Plugin or App; a Plugin does not depend on App, Horizontal or Module implementation packages (contract packages do not count); Apps have only registered edges between them; the exception list is recorded by package path, only removals are allowed and no additions (checked in review), and `unusedLayerExceptions` finds the edges that no longer exist in the repository) |
| [src/isolated-plugin-host.ts](src/isolated-plugin-host.ts) | The decision 85 zero-built-in-plugin in-memory Host `createIsolatedPluginHarness`, on the kernel's `ActionService`, and `IsolatedHostBoundaryError` (`ISOLATED_HOST_CROSS_PLUGIN_DENIED`). It loads no unrelated built-in plugin by default and supports explicit `stubs` to simulate cross-boundary calls |
| [src/index.ts](src/index.ts) | Public check API and the `createIsolatedPluginHarness` / `fakeActionClient` / `loopbackModel` entry points |
| [src/browser/cdp.ts](src/browser/cdp.ts) | `ChromeHarness`: commands, standing listeners and one-time events, timeout information |
| [src/browser/page.ts](src/browser/page.ts) | `ChromePage` (in-page waiting, clicking, filling, viewport, screenshot), `locateTestChrome`, `launchHeadlessChrome`, and press guards (`armPress`, `pressLanding`) |
| [src/local-host-http/index.ts](src/local-host-http/index.ts) | `LocalHostHttpClient`, `LocalHostHttpError`, management helpers (granting, revoking, reading access, creating a project, installing a plugin), and `orderGrantViews` |
| [tests](tests) | Rule regressions |

Read the existing caller [scripts/check-package-boundaries.mjs](../../scripts/check-package-boundaries.mjs) to see how it is assembled.

## Integration and boundaries

This package stays business-independent (no product selectors or Host assembly) and does not replace module tests, browser acceptance, or migration checks. New boundary rules require both allowed and refused cases.

CDP timeout errors keep the original limit, message, and stack, with `Error.cause` carrying `{ nodeCpuMs, eventLoopActiveMs, eventLoopIdleMs }` and `error.diagnostics` carrying `{ chromeMessages, chromeTopMethods }` (no extra CDP traffic). With `ChromeConnectOptions.profileTimeouts` enabled (off by default), 10 ms sampling (rotating every 20 s) adds truncated `nodeSelfTime`, `nodeSelfTimeComplete`, and `profileReadMs` (bounded at 150 ms after timeout decision; rejection lands within `limit` to `limit + 250` ms; `close()` disconnects immediately; `elapsed` is floor-rounded ms from `performance.now()`).

`/browser` uses only Node 24 built-ins (`WebSocket`, `node:child_process`), and the root entry remains pure rules. `/local-host-http` uses Node `fetch` and `node:crypto`, action types from `@molis-ai/molis-work-contracts/platform/actions`, and `isHostAgentClient` from `@molis-ai/molis-work-contracts/platform/permissions`. Product-specific browser and Host fixtures live in `tests/fixtures/` (`goal-browser.ts`, `plugin-builder-browser.ts`, `test-home.ts`, `goals-mcp-grants.ts`). Importing `molis-work-test-kit/browser` marks a test as a browser test for `scripts/ci-linux-probe/select.mjs`.

Workspace dependencies: `@molis-ai/molis-work-contracts`, and `@molis-ai/molis-work-kernel` for the isolated Host (a copy of its checks here would drift from it); only `/sqlite` uses `@molis-ai/molis-work-storage`. See [package.json](package.json).

## Local development

Run the following commands in the **repository root**, with Node.js 24+ and the pnpm configured in the repository. For the first setup run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-test-kit typecheck
pnpm --filter @molis-ai/molis-work-test-kit build
```

```bash
pnpm boundary:check
pnpm boundary:test
```

The boundary check scans the real workspace sources; the rule tests cover allowed imports, refused imports and dependency cycles.

## Development requirements

- Owns: the zero-built-in-plugin in-memory Host `createIsolatedPluginHarness` (the default physically isolated fixture for decision 85 single-plugin and single-module unit tests, in the root entry point); the import boundary rules; business-independent headless Chrome launch and DevTools driving (subpath `/browser`); the client for the local Host HTTP management interface and its grant and project calls (subpath `/local-host-http`). Deterministic clocks, fake actions, temporary business tables and seed data stay in each test. `/sqlite` provides a test entry point for a raw connection, opened by storage; creating tables, read-only parameters and closing are up to the test.
- Does not own: business fixtures, rules or assertions that belong to one Module; any product selector; Host, grant and project assembly (that is in `tests/fixtures/`); deciding whether a grant should be accepted (that is the Host's check; here the client only sends the request and relays the refusal).
- Public entry: `@molis-ai/molis-work-test-kit` (`src/index.ts`), `@molis-ai/molis-work-test-kit/browser` (`src/browser/index.ts`), `@molis-ai/molis-work-test-kit/local-host-http` (`src/local-host-http/index.ts`), and `@molis-ai/molis-work-test-kit/sqlite` (`./sqlite`), all exported through `dist`, with no deep import into `src/`; contract `@molis-ai/molis-work-contracts/platform/testing`.
- Depends on: `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-kernel` (the isolated Host runs on its `ActionService`); only `/sqlite` uses `@molis-ai/molis-work-storage`, to open the project database connection. Direction: platform packages depend only on contracts/platform and lower platform packages (section 1 of the [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md)).
- Invariants:
  - The rules are business-independent and do not replace module tests, browser acceptance or migration checks.
  - A new boundary rule comes with both allowed and refused cases, and does not rely on checking a fixed file count.
  - Every timeout and diagnostic of the browser driver is a parameter; a test keeps its original limit and failure message through parameters, and the defaults here are not changed to suit one test.
  - A reply that has already been read settles by the reply: after the timer fires, it first yields one check phase and only then decides whether to time out. The timeout diagnostics are attached only to `error.diagnostics`, and `cause`, the failure message and the limit do not change.
  - Closing a harness-launched Chrome sends `Browser.close` and waits for real main-process `exit` (1 s forced-exit budget: SIGTERM halfway, SIGKILL at expiry, immediate SIGTERM on protocol/connection error; concurrent closes share termination; `ChromeHarness.connect` drops only its connection). After exit, it waits at most 500 ms for stderr `close` so helper processes finish before deleting the user data dir (avoids Linux `ENOTEMPTY`). Default DevTools address wait is 30 s.
  - A browser started through `launchHeadlessChrome` (`ChromeHarness.start` also goes through it) has only this one set of standard launch arguments, and every one is always passed (`STANDARD_ARGS`; the package's own test checks that this line matches the code): `--headless=new`, `--lang=zh-CN`, `--accept-lang=zh-CN`, `--disable-gpu`, `--disable-background-networking`, `--disable-component-update`, `--disable-extensions`, `--disable-background-timer-throttling`, `--disable-renderer-backgrounding`, `--disable-backgrounding-occluded-windows`, `--no-first-run`, `--no-default-browser-check`, `--remote-debugging-port=0`, `--disable-features=OptimizationHints`, `--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4`, plus a fresh user data directory for every launch. The blink settings expose a fine mouse pointer on headless Linux (overridable by touch emulation); disabling `OptimizationHints` prevents stray CRX3 downloads into download test dirs (`BL-test-browser-stray-download`); `extraArgs` only appends (merging `disable-features`) and cannot remove standard flags. Changing this set requires rerunning the `/browser` tests below.
  - The local Host HTTP grant and project calls go only through the Host's own settings interface. There is no shortcut that writes the grant file, and the client does not judge in the Host's place: a refused grant is thrown as it is (status, code, the Host's words), and `grantMcpActions` only adds which action it was. Each route string has its owner file written next to it (`web-mcp-action-settings.ts`, `web-project-settings.ts`), and a renamed route shows up as a 404 in every grant test.
  - The order of a set of grants is decided only by the declarations (`required_actions`, `required_roles`), and a cycle throws before anything is sent. An external client must first have its switch turned on in the space: `grantMcpAction(s)` turns it on for the test (`setMcpClientSwitch` can switch it on or off by itself), and then allows the actions one by one.
  - No runtime library outside the package is relied on; it does not import the Host, a module, a horizontal service or a plugin.
  - This package's own tests run with `pnpm --filter @molis-ai/molis-work-test-kit test`.
- Run after a change: `node scripts/run-tests.mjs tests/import-boundary-template.test.ts tests/workbench-registration-boundaries.test.mjs tests/ci-linux-probe.test.ts`, and the package's own `pnpm --filter @molis-ai/molis-work-test-kit test` (the exception list only shrinks and never grows; since `113-2` the health guardrail no longer counts it, and review checks it; an edge that is no longer used is still refused by `layer-exception-unused` in `pnpm boundary:check`); if `/browser` changed, also run (needs local Chrome, in the scheduled browser slots) the 5 browser smoke tests in `tests/ci-product-subset.txt`, `tests/shelf-client-boundaries.e2e.test.ts`, `tests/functions-draft-retention.test.ts`; if `/local-host-http` changed, also run `tests/mcp-action-settings.test.ts`, `tests/workspace-read-actions.test.ts`, `tests/action-gateway.test.ts`, `tests/external-mcp-actions.test.ts`, `tests/goals-mcp-grants-fixture.test.ts`
- Related handbooks: [docs/platform/CONTRACTS-AND-OPERATIONS.md](../../docs/platform/CONTRACTS-AND-OPERATIONS.md), [docs/system/PACKAGE-BOUNDARIES.md](../../docs/system/PACKAGE-BOUNDARIES.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration notes](../../docs/system/PACKAGE-BOUNDARIES.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)


The statuses above track the architecture implementation scope. Current behavior is defined by this package's public entry points, its callers and the matching tests.
