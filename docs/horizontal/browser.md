# Browser (side panel and page surface driver)

**In plain words:** one Chrome-family process per Home, driven over stdio DevTools pipes rather than a TCP port, that serves both the side-panel browser a person uses and the surface driver the Assistant and Plugin Studio QA read and act through.

**Authoritative package description:** [`horizontal/browser/README.md`](../../horizontal/browser/README.md) (package name `@molis-ai/molis-work-service-browser`).

## Provides

- **Home browser process (`BrowserHost`, `lazyBrowserHost`)**: starts one Chrome-family browser per Home on first use (`--remote-debugging-pipe`, never opening a DevTools TCP port), isolates its profile, downloads and staged uploads under `<Home>/browser/`, and tracks address-bar search engines.
- **Browser discovery and fixed-version fetch (`locateBrowser`, `locateFixedBrowser`, `fetchFixedBrowser`, `FIXED_BROWSER`, `homeBrowser`, `fetchHomeBrowser`)**: finds an installed Chrome-family executable or fetches the pinned Chrome for Testing archive when the person asks, checking SHA-256 and byte length before unpacking.
- **Page surface driver (`createBrowserSurfaceDriver`)**: builds and injects the bundled page programs (`surface-capture.js`, `surface-read.js`, `surface-resolve.js`) so the Agent Host and Plugin Studio QA can observe accessibility trees and perform bounded input (`@molis-ai/molis-work-contracts/services/ui-surfaces`). Supports `onlyOrigins` process confinement for QA sandboxes.

- **Pages (Decision 138)**: in a project, one page for each conversation that uses the browser, shared by the person and that conversation's AI, and one of the person's own, which AI only looks at (`createPersonPageLook`). All are in the one browser and share its sign-ins. Past six running, the longest unused is put away and opens again at its address; one in use, on show or half filled in never is. `pagesOf` lists them for the panel, `glance` is how one looks now, and a conversation's page closes when it is archived or deleted.

## Does not own

HTTP routes, the `/browser` WebSocket (`attachMolisWorkBrowserSocket`), and the person's site decisions, AI-use toggle and whether pages of this computer are asked about (`BrowserSiteDecisions`, stored as grants in the permission service); those live in [`apps/local-host/src/browser/browser-http.ts`](../../apps/local-host/src/browser/browser-http.ts).

## Current source and requirements

`horizontal/browser` + Host wiring in `apps/local-host/src/browser/browser-http.ts` and `apps/local-host/src/plugin-studio/qa-browser.ts`. Security invariants: [S-command-sandbox](../system/security-invariants/S-command-sandbox.md), [S-surface-browser-round](../system/security-invariants/S-surface-browser-round.md), [S-studio-qa-browser](../system/security-invariants/S-studio-qa-browser.md).
