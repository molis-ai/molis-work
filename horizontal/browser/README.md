# @molis-ai/molis-work-service-browser

The browser the Host drives for the person and for AI. It keeps one Chrome per Home and talks to it over the DevTools protocol. It handles that browser's pages and search engines, reads what a page shows, and operates it: the side panel's browser and the Assistant's reading of a page's surface. It was split out of `apps/local-host` in `62-4B-2e`.

## Integration and boundaries

`BrowserHost` starts and owns the Chrome of one Home. `lazyBrowserHost(home, listening)` starts it on first use, and `locateBrowser` finds an installed Chrome-family browser through the runtime host's executable resolution. `fetchFixedBrowser` gets one fixed version when the person asks and there is none, and keeps nothing whose checksum differs (`locateFixedBrowser` finds it later). A browser that shows the platform's own pages to an Agent is given `onlyOrigins`: the process itself then loads those origins and nothing else, whichever page, frame or worker asks ([S-studio-qa-browser](../../docs/system/security-invariants/S-studio-qa-browser.md)); a driver over a page that only frames another document reads and acts in that document (`framed`). The Host drives it over two pipes (`--remote-debugging-pipe`), never a port: a DevTools port asks for no password, so any program here, a command the AI runs included, could take the browser over (S-command-sandbox). `createBrowserSurfaceDriver` reads and operates a page for the Agent Host through `@molis-ai/molis-work-contracts/services/ui-surfaces`.

The three page programs (`surface-capture.js`, `surface-read.js`, `surface-resolve.js`) are built from `src/programs/surface-nodes.ts` into `dist/` next to `surface-nodes.js`, which reads them from its own directory at load.

What stays with the Host: the browser's HTTP routes, its WebSocket (`attachMolisWorkBrowserSocket`), and the person's standing decisions about sites and the switch for AI's use of the browser (`BrowserSiteDecisions`, stored as grants in the Host's permission service), all in `apps/local-host/src/browser/browser-http.ts`.

## Development requirements

- Owns: the Home's Chrome process and its DevTools connection (`BrowserHost`, `lazyBrowserHost`, `locateBrowser`, `fetchFixedBrowser`), browser pages, addresses and downloads, search engines, the surface programs injected into a page, and the surface driver (`createBrowserSurfaceDriver`) with its rounds, observations and input; browser error codes (`browserErrors`).
- Does not own: the browser's HTTP routes, WebSocket and site decisions (`apps/local-host/src/browser/`); the permission service (`apps/local-host`).
- Public entry: `@molis-ai/molis-work-service-browser` (`src/index.ts`) and, for tests that check address, filename or load-error helpers, `@molis-ai/molis-work-service-browser/testing` (`src/testing.ts`), both exported through `dist`; contract `@molis-ai/molis-work-contracts/services/browser`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-host-base`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-service-runtime-host`, `@molis-ai/molis-work-storage`. Direction: a Horizontal Service; `apps/local-host` depends on it, and it depends on no app, module or plugin ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - The browser listens on no port of this computer, and one message from it is at most 256 MiB: past that the connection and the browser end, never the Host (S-command-sandbox). A Host that is gone closes the pipes, and the browser quits by itself.
  - Once a round's original turn is invalidated, the document replaced, the target changed or taken over, later reads and every business input are refused, and an invalidated node never falls back to backup coordinates (S-surface-browser-round).
  - A person's file given to a page is a private copy in the Home's `browser/uploads/`, and it does not outlive its use: `BrowserPage.chooseFiles` keeps it until that page or the browser closes, and starting the browser clears what an earlier run left there and in `browser/downloads/`. Only entries directly in those two directories are removed, and no link is followed out of them.
  - The page programs are read from the package's own `dist`, never from a path outside it.
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/security-invariants-browser-connection.test.ts tests/security-invariants-browser-focus.test.ts tests/security-invariants-browser-round.test.ts tests/browser-page-screencast.test.ts tests/browser-observation-text.test.ts tests/browser-http-upload.test.ts tests/side-panel-platform.test.ts tests/security-invariants-studio-qa-browser.test.ts tests/studio-qa-browser.e2e.test.ts`.
- Related handbooks: [Local Host](../../docs/platform/LOCAL-HOST.md), [Security invariants](../../docs/system/SECURITY-INVARIANTS.md).
