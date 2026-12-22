# @molis-ai/molis-work-host-base

What every part of the local Host shares below its services: the Host log, the Host's own error codes, the two outbound doors to the public network, socket authority and page sessions, the language of the request under way, and the wording of errors. It was split out of `apps/local-host` in `62-4B-2e` so the parts of the Host that become packages of their own (browser, computer use, materials, installer) reach these through one package instead of through the Host.

## Integration and boundaries

The platform's own words and languages belong to the Workbench, which this package must not import (a foundation package depends on no app). The Host provides them once, when its text tools load: `apps/local-host/src/ui-text-provider.ts` calls `providePlatformText({ languages, words, hostTextInstalled })`. Until then `platformText()` throws, so a process that reads error wording or the request's language without loading the Host's text tools fails loudly instead of falling back to a guess.

`request-locale.ts` holds the language scopes (`runWithLocale`, `runBackgroundWork`, `runDevelopmentText`, `runWithPluginText`, `runWithRegisteredText`) and what reads them (`activeLocale`, `pageLocale`, `appearanceLocale`, `textScope`). The Workbench's own language helpers bound to the request (`resolveWebLocale`, `localeSetCookie`, `renderLocaleSwitch` and the rest) stay in `apps/local-host/src/web-locale.ts`, because they are the Workbench's.

`host-process.ts` holds two facts about the running Host process that its split-out services need and cannot read for themselves: the application's own bundle identifier and the Home of the call being served (the one the request or background work runs in, else the configured one). The release profile is read by the desktop build and the release tools as well, so it stays with the Host, which calls `provideHostProcess({ applicationIdentifier, configuredHome })` when `apps/local-host/src/product-home.ts` loads. Until then `hostProcess()` throws. `requestDateTimeLocale()` turns the request's language into the locale used for dates and collation, from the provided language catalog.

`web-sessions.ts` and `socket-authority.ts` are the page-session and socket-authority checks every HTTP and WebSocket surface of the Host goes through; `control-token.ts` compares a presented Host control token in constant time. Reading and writing the control token file stays with the Host (`web-control-token.ts`), which knows the Home.

`public-https.ts` and `source-https.ts` are the only doors a plugin's or a feed's request takes to a public address (S-10): the address is checked against the shared public-address table and the connection is pinned to the checked address.

## Development requirements

- Owns: the Host log (`hostLog`, `captureHostLog`, `repeatingFailure`), the Host's error codes (`hostErrors`), the registry of the ports the Host process serves or owns (`trackHostPort`, `trackHostListener`, `trackHostChildEndpoint`, `isHostEndpointPort`), public HTTPS and source fetching (`sendPublicHttps`, `readSource`), socket authority and page sessions (`bindSocketAuthority`, `WebSessions`, `withWebSessionRequest`), the control-token comparison (`controlTokenMatches`), sync error keys, the request's language scope (`runWithLocale`, `activeLocale`, `pageLocale`, `requestDateTimeLocale`), the Host process facts (`provideHostProcess`, `hostProcess`), the platform text port (`providePlatformText`, `platformText`) and error wording (`readWorkbenchText`, `localizeActionErrorResponse`, `gatewayActionErrorResponse`).
- Does not own: the Workbench's words, language catalog and language helpers (owned by `apps/workbench`, provided by the Host); the Host's text tools and plugin language packs (`apps/local-host/src/ui-text-provider.ts`); the control token file, the release profile and Home resolution (`apps/local-host`); inbound HTTP handling (`apps/local-host/src/web-http.ts`).
- Public entry: `@molis-ai/molis-work-host-base` (`src/index.ts`, exported through `dist`); contract `@molis-ai/molis-work-contracts/platform/app-host`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-kernel`, `@molis-ai/molis-work-plugin-runtime`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`, `@molis-ai/molis-work-ui-host`. Direction: a low-level platform package below the Host; `apps/local-host` and the packages split out of it depend on it, and it depends on no app, module or service ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - A request to a public address goes only through `sendPublicHttps` or `readSource`, which refuse private, loopback, link-local, shared, multicast, reserved and documentation ranges and pin the connection to the checked address (S-10).
  - Pages get only a random page-session proof; the Host control token never enters a page (S-web-sessions). A control token is compared in constant time.
  - A port the Host serves or owns (its web listener, the Chrome it started) is recorded for as long as it is held, in one registry per process, so a plugin's local-page read refuses it (S-44).
  - The platform's words are read only through `platformText()`, which the Host provides; this package imports no Workbench code.
  - `activeLocale()` is `null` once the scope that opened it has ended, so a timer started in a request does not keep that page's language.
- Run after a change: `node scripts/run-tests.mjs --jobs 2 tests/security-invariants-public-https.test.ts tests/security-invariants-web-sessions.test.ts tests/host-log.test.ts tests/sync-error-locales.test.ts tests/local-host-locale-pack-2.test.ts tests/security-invariants-plugin-local-page.test.ts`.
- Related handbooks: [Local Host](../../docs/platform/LOCAL-HOST.md), [Contracts and operations](../../docs/platform/CONTRACTS-AND-OPERATIONS.md), [Security invariants](../../docs/system/SECURITY-INVARIANTS.md).
