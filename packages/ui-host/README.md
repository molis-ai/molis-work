# UI extension registration and loading

Lets the Workbench compose Plugin UI from contributions and slots, and checks identity and format when a contribution is registered and mounted.

Package name: `@molis-ai/molis-work-ui-host`. It is an internal workspace package, used through the repository build and Host assembly.

## A typical call

A plugin submits a description with `UiPageContribution`. The platform fills in the owner from the current install and registers the contribution in `UiHost`. The browser loads the plugin page's module in its own isolated frame and draws it. [Platform-owned parts](../../apps/workbench/src/ui-composition.ts) may register renderers; `mount` checks that the surface is compatible with the target slot, and `mountDeclared` picks the slot from the declared `target_slot_id`. A plugin's `invalidate()` notifies the page to read again only when the activation is valid and views are declared.

## Where to read the code

The public entry point is [src/index.ts](src/index.ts). Production calls use the package name or the subpaths declared in package.json; the links below help you find the implementation and are not examples of deep imports.

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | UiHost registration, rendering and mounting |
| [src/declared-mount-host.ts](src/declared-mount-host.ts) | The `mountDeclared` interface, where a platform part picks the target slot by the surface declaration |
| [src/plugin-client.ts](src/plugin-client.ts) | The Plugin UI access boundary |
| [src/view-registry.ts](src/view-registry.ts) | Workbench views sorted by declaration. The workbench uses `placements(slot)` to get the original manifest input and the placement result together, so the owner of different directory entries is kept. |
| [src/text-sources.ts](src/text-sources.ts) | The Host registers and withdraws locale readers by the activation object actually in use. Platform word sources may be shared; a plugin's word source is for that instance only. |
| [src/plugin-directory-words.ts](src/plugin-directory-words.ts) | Projects the plain directory text from the Manifest's original text and the exact word source. The workbench then trims the display fields. |
| [src/client-lifecycle.ts](src/client-lifecycle.ts) | Browser mounting, cancelling and resource release, injected by the Host |
| [src/call-id.ts](src/call-id.ts) | `shortCallId`, the short form of the diagnostic number (the call id) that people see: the first 8 characters, used by server-side rendering of the settings page. How a number is shown belongs to the UI, so it is not in the kernel |
| [src/request-client.ts](src/request-client.ts) | The shared browser request helper: control headers, idempotency key, same-origin check, error shape and the diagnostic number button, injected by the Host |

Read the existing caller [apps/local-host/src/plugin-executor.ts](../../apps/local-host/src/plugin-executor.ts) to see how it is assembled.

## Integration and boundaries

The UI Host does not interpret Goal, Feed or Artifact state. The Host lifecycle is responsible for releasing the registration of a Plugin client; the registration and rendering protocol does not mean that arbitrary HTML or script gets isolated execution.

See [package.json](package.json) for workspace dependencies. The UI contracts come from `@molis-ai/molis-work-contracts`, and text references and key rules reuse `@molis-ai/molis-work-plugin-sdk/ui`.

## Browser lifecycle

The workbench instantiates `UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT` and manages mounting per root node. A repeated mount returns null. A plugin in an isolated frame receives `host.root` and `host.scope` in the browser entry point it exports as default. While hidden, visibility resources are paused, and they are read again on demand after the view is shown. When the root node is destroyed or the page is left, requests are cancelled and resources released.

`listen`, `timeout/clearTimeout`, `frame/cancelFrame/nextFrame`, `observe`, `own` and the cancellable `delay` belong to the mount lifecycle; `whenVisible(signal => cleanup)` and `poll(read, delay, onError)` belong to the visibility lifecycle. A mount is visible when this document is visible, neither the root node nor any ancestor has `hidden`, and the frame it is in is visible. Empty business content does not affect visibility.

Requests pass the unmount signal through `scope.fetch`. After reading the response body, `scope.assertCurrent(signal)` is required before changing any state. A visibility query uses the `whenVisible` signal, and a write command keeps the mount signal. Leaving the page does not cancel a server-side task, and an automatic retry is never allowed. SSE is closed in the `whenVisible` cleanup, and on resume the server state is read first. The idempotency key, the error shape and the diagnostic number belong to the shared request helper (next section); the error wording, where it goes on the page and whether to keep the input still belong to each UI.

Wired in so far: Images, Coding and its sub-panels, the Git companion panel and the standalone Diff, the Host review view, the Builder authoring surface/Studio and its record components, and the Shelf and its result panel. Pages and Lingguang use `whenVisible` to take back blank entries when the page is hidden. When the document closes, while it is active it registers its own conditional revoke action through `host.view.onClosing`, and the trusted Host sends it and then revokes the page grant. A tab or window that is only hidden (`document.hidden`) does not count as leaving. A page that hosts a same-origin child frame installs `FRAME_VISIBILITY_RELAY_SCRIPT` once, and sends `molis:frame-visible` to the child page when visibility changes or the frame loads. The child page accepts the notice only from its same-origin direct parent page, and when the frame is removed it releases the mount through `pagehide`. An opaque `srcdoc` still receives `state` through a `MessagePort`.

## Browser requests

`createUiRequest`, `createUiFailureView` and `UI_REQUEST_CLIENT_SCRIPT`, which installs them in the page, are the only helpers with which a browser sends requests to the Host (W3-10); the type is in the contract `@molis-ai/molis-work-contracts/platform/ui` (`UiRequest`). The two factories are independent of each other and are embedded in the page with `toString()`, so they refer to no name in the module, and the page's `fetch`, origin, token, translation, clipboard and clock are all passed in through ports (`UiRequestPorts`, `UiFailureViewPorts`). The page budget is counted in bytes (the workbench main program has this part), so the page program embeds the factory source with the compiled indentation removed, and a factory therefore must not contain a multi-line string (no template strings); `tests/ui-request-client.test.ts` guards this. The page program is installed once per page and exposes `molisWorkRequest`; `host.request` in an isolated page is forwarded through the parent page.

- It sends only to the same origin as this page: another origin, another port or a protocol-relative address always gets `ui_host.cross_origin` and no request is sent (the browser side of security invariant S-03, `tests/security-invariants-browser-request.test.ts`).
- A page request carries a page proof bound to the session cookie, and a change also carries an idempotency key and a content type. The caller cannot override reserved request headers. Every request uses `cache: "no-store"` and is sent once.
- A failure is a plain `Error` (not a subclass) with `code`, `status`, `callId` and `body`; the error body is recognized only as `{ error, code?, call_id? }`. When there is no answer, a read reports `ui_host.unreachable` and a write reports `ui_host.outcome_unknown`, and neither shows the browser's own English words.
- `request.stream(url, { body, signal, scope, onProgress })` sends one POST and reads the Runtime's NDJSON: UTF-8 is split into lines across chunks, progress goes to the view first, and the stream ends with exactly one result/error last line. An HTTP failure and an error line use the same error object, with the details kept in `body.details`; a stream with no last line or one that breaks midway reports `ui_host.outcome_unknown`, and a wrong format or data after the last line reports `ui_host.invalid_response`. Every chunk and every line checks cancellation and mount state, and the reader is released at the end; preview text does not mean it was saved.
- The diagnostic number is read only from `call_id` in the error body (the Host writes it only when it can be found in the call records), and not from a response header. `show` and `toast` add a "Diagnostic ID xxxxxxxx" button to the error area or the toast, and one click copies the full number. The short number shown is the first 8 characters of the number.
- The code prefix `ui_host.*` belongs to this package: `cross_origin`, `unreachable`, `outcome_unknown`, `invalid_response`, `uncoded`.

The workbench gets the write request headers from the same helper through `molisWorkControlHeaders()`. A plugin page uses the granted request capability only through ports and cannot get the workbench's credentials.
The [page terminal](../../apps/workbench/src/terminal/page-terminal.ts) connection is managed by the shell. A plugin mounts a terminal view through `host.terminal.mount`.

## Local development

Run the following commands in the **repository root**, with Node.js 24+ and the pnpm configured in the repository. For the first setup run `pnpm install --frozen-lockfile` and `pnpm build`; after that you can check this package alone.

```bash
pnpm --filter @molis-ai/molis-work-ui-host typecheck
pnpm --filter @molis-ai/molis-work-ui-host build
```

Existing behavior examples and regressions: [workbench-ui-platform.test.ts](../../tests/workbench-ui-platform.test.ts), [plugin-host-executor.test.ts](../../tests/plugin-host-executor.test.ts). After the build above, run:

```bash
node scripts/run-tests.mjs tests/workbench-ui-platform.test.ts tests/plugin-host-executor.test.ts
```

Read the inputs and assertions in the tests to see how it is wired in, the results and the error branches.

## Development requirements

- Owns: UI contributions, slots, embedding, isolation and the Host bridge.
- Does not own: plugin product behavior, Module business facts.
- Public entry: `@molis-ai/molis-work-ui-host` (`src/index.ts`, exported through `dist`, with no deep import into `src/`); contract `@molis-ai/molis-work-contracts/platform/ui`.
- Depends on: `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk`. Follow section 1 of the [package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md).
- Invariants:
  - Before mounting, check that the surface and the target slot are compatible, and check identity and format.
  - `UiHost.register` accepts only `OwnedUiContribution`. The platform copies the plugin's contribution description and fills in the owner from the trusted Manifest. Only platform-owned parts use `ownedContribution` to keep a draw function. A `ui:register` declaration that carries its own `plugin_id` (even its own) always gets `ui_host.plugin_denied` (PG-098).
  - `mountDeclared` looks only in the Host's own slots for the one that the surface declares; if it is not found it refuses (`ui_host.slot_incompatible`) and does not fall back to another slot.
  - The registration and rendering protocol does not mean that arbitrary HTML or script gets isolated execution.
  - The Host lifecycle is responsible for releasing the registration of a plugin client; it does not interpret Goal, Feed or Artifact state.
  - `invalidate(target?)` notifies only the partition of this activation. A running plugin that has not declared `ui.views` returns quietly, and a call after it is disabled is still refused (`ui_host.plugin_denied`).
  - The request helper sends only to the same origin as this page; the cookie-paired page CSRF proof is not sent with it to another origin; it does not read the Host control token; it does not retry automatically; the diagnostic number is taken only from `call_id` in the error body.
- Run after a change: `node scripts/run-tests.mjs tests/workbench-ui-platform.test.ts tests/plugin-host-executor.test.ts tests/plugin-declarative-mounting.test.ts tests/ui-client-lifecycle.test.ts tests/ui-request-client.test.ts tests/security-invariants-browser-request.test.ts tests/client-script-undeclared.test.ts tests/ui-request-client-pages.test.ts tests/ui-call-id.test.ts tests/plugin-ui-invalidate.test.ts`
- Related handbooks: [docs/platform/UI-PLATFORM.md](../../docs/platform/UI-PLATFORM.md), [skills/molis-plugin-dev/ui.md](../../skills/molis-plugin-dev/ui.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Further reading

- [Responsibilities and integration notes](../../docs/platform/UI-PLATFORM.md)
- [Architecture and current implementation index](../../docs/SSOT-MATRIX.md)


The statuses above track the architecture implementation scope. Current behavior is defined by this package's public entry points, its callers and the matching tests.

Plugin owners register `host.onRefresh` to reread data in their visible mount. The workbench delivers changes over the Home session’s shared event stream. `whenVisible` owns the initial read and its cancellation.

A protected same-origin read can set `control: true` explicitly in `UiRequestInit`. The request helper attaches only the page's own session token (`x-molis-work-page-session`) to same-origin requests, strips any caller-supplied header of the same name, never sends the Host control token into the page, refuses cross-origin targets (`ui_host.cross_origin`), and does not claim a one-time write key for GET. A plain GET does not attach `x-molis-work-page-session` by default. The matching test is the WUA-10 case in `tests/ui-request-client.test.ts`.
