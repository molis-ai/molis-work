# Service plugin catalog

`@molis-ai/molis-work-integration-catalog` provides several plugins in one package, and each plugin has its own Manifest, UUID and language files. The [registration entry](src/registration.ts) lists RSS, GitHub, Gmail and the other catalog services in turn. The build generates the catalog and the separate worker entries through each plugin package's `./registration`, and entries in the same package share code. The registration order does not decide the start time.

## A typical call

The Host looks up sources in the caller's partition according to the Manifest. The plugin binds a source with `pollingSource` in an isolated process and completes the check or the sync. When an account is needed, the plugin calls `control.account.request`, and the Host checks the authorization and the address and then attaches the credential. OAuth sign-in and identity reading run as the `auth.methods` declaration says. Service actions live in `src/services/<id>/actions.ts`; for how to write them see [Writing actions for a service](../../../docs/platform/PLUGIN-DEVELOPMENT.md#writing-actions-for-a-service).

A Jira/Confluence token site accepts only an HTTPS `*.atlassian.net` root address (a host name without the protocol is also accepted), and Salesforce accepts only the HTTPS `*.salesforce.com` instance root address that the current Host uses. It refuses credentials, ports, paths, a query, a fragment and look-alike domains, and only then builds the identity/list request. Atlassian OAuth keeps the `api.atlassian.com/ex/<service>/<cloud_id>` that the Host currently produces, but the base must match the service and the cloud id exactly. It shares [src/catalog-entry.ts](src/catalog-entry.ts), and health/sync/whoami all go through it.

A business failure inside an HTTP 200 maps only to a closed set of error types with fixed recovery text. The remote's own `error`, `errmsg`, `msg` and GraphQL errors wording never enters the Connector/Listener receipts or the Feed log. Known authentication codes still require reconnecting, and HTTP 429 keeps the retry time. It does not recognize or strip the remote's wording with a regex on secret strings.

`documents[integration_id].read({ url }, control)` reads the body of Notion, Feishu, Lark or Google Docs and returns the title, the body, the source and a notice of format limits. It re-checks this call before every request and requests only the official API that the matching service declares. The reason for a cancel is thrown as it is, and exceeding the limit, a failure and a cancel all release the response stream. Versioning and de-duplication are handled by [the Artifacts library](../../../docs/modules/artifacts.md#从文档工具导入).

Each service defines its Feed source in [services/](src/services/), under `feed` in `spec.ts`. [src/provider.ts](src/provider.ts) tracks the position. Paginated sources return `more` when the next batch is ready to read. How much history a source can recover depends on what the service still retains.

- **Newest first** (Outlook's inbox, Teams, Google Drive, Notion, Jira, Confluence, HubSpot, Salesforce, X, Linear, GitLab, Stripe, Vercel, Sentry, Hugging Face, Canva, ClickUp, Intercom): pages are read until one holds an entry older than the newest of the last pull, by the service's clock. A first pull brings the newest page. HubSpot's search reaches ten thousand results, so a longer absence goes on from the time of the last one read. Intercom's search states no order, so a pull reads everything that changed since the last one (a day back the first time).
- **Changes** (OneDrive, Dropbox, Box) span all folders. The first pull saves the current position without importing existing files. A preview lists the top folder. An expired position produces `stale_history`. Pull now sets a new position (`mode: "rebuild_cursor"`). Changes between the last successful pull and this reset may be missing.
- **Lists** (Slack, Zoom, SharePoint, monday, Airtable and Cloudflare) save progress after each successful page. Discord and Supabase read one response per pull. Google Calendar and Asana collect all pages in a single batch. Calendar covers events overlapping the period from 24 hours ago to 30 days ahead. Asana reads unfinished tasks assigned to the person in the first workspace returned by the service.

A position belongs to the account it was read with: when the source is given another account, it starts again there. The Host carries answers up to 1 MiB, so services that answer whole objects are asked for small pages.

A 403 asks for a new sign-in only when the answer does not say something else: [src/refusals.ts](src/refusals.ts) reads a rate limit and, for Google, an API that is not turned on. The stable account id is stated once, as `account_id` in the service's `spec.ts`; its OAuth method and a pasted token both read it there.

## Language files and service implementations

The package's shared text is in `locales/`. Each service provides its own text in `providers/<id>/locales/`, and the Manifest declares the prefix with `ui.locales.text_prefix`. At package build time, [build-locales.mjs](build-locales.mjs) writes the language files into the module as data. [provider-words.ts](src/provider-words.ts) looks up words by the reader's language, so a worker does not need to read the disk.

- **GitHub** ([src/services/github](src/services/github/index.ts)) uses the platform's OAuth device flow. The reader takes only the next page number from the official API and rebuilds the request to `https://api.github.com/notifications`. It rejects other destinations and redirects. Each batch reads up to 20 pages. When more pages remain, Feed commits the batch and continues in the same run. A failure or rate limit preserves the last committed cursor. Only the first page uses a conditional request. The reader saves its Last-Modified value as pending until the final page arrives. A 304 creates no new entries. A preview reads the first page without advancing the cursor.
- **Gmail** ([src/services/gmail](src/services/gmail/index.ts)): the authorization method (the authorization and token addresses, scope and identity request) is written as Manifest data, and authorization, callback and token refresh are done by the platform's generic OAuth flow. This service does not take the secret store, and cannot see the authorization code, the verifier, the client secret or the refresh token (RAC-2482). The preset mail-reading scopes are in `scope.ts`, and the pure source display projects `GMAIL_SCOPE_PRESETS` into `scope_options`.
  - A first sync (or recovery) records the mailbox position and asks Gmail to list message IDs matching the selected query. Each page is saved separately. A page token in the cursor lets the next batch resume the listing at that same mailbox position.
  - Incremental sync asks for history positions and the IDs of new or relabeled messages. Those IDs may include mail outside the selected range. Each batch checks up to 25 candidates across up to 20 pages of history. It asks for each message's ID and current labels before requesting details for a match.
  - Gmail may change a label between requests. For both kinds of sync, if the labels in the returned details no longer match, the provider skips that message without fetching further parts or importing it. Sync never changes mail in Gmail.
  - A batch with more work sets `more`. Feed saves the batch and its position before continuing in the same run. The history cursor can resume within a single large record. A read failure preserves earlier batches. If Gmail no longer knows the history position, the run repeats the listing once. An expired authorization requires reconnection.
- **RSS** ([src/services/rss](src/services/rss/index.ts)) provides the subscription directory, a typed-in address and the channel form through `setup`. The worker parses RSS and Atom and handles conditional requests and the failure cursor. The Host checks and reads the address. One pull takes at most its limit of entries (20): the first read takes the newest ones; entries that arrive later than one pull can take are read by the following pulls, and no validator is sent until the source has caught up.

Credentials are not written into the Source or Signal body; none of the three services owns Source/Signal/Feed state. The real account check returns the account identity from the authenticated response in `health().account`; when it is not obtained, it is left empty and a local display name does not stand in. Tests use isolated data or injected ports, and passing does not mean a real account is connected.

## Where to read the code

| File | Purpose |
| --- | --- |
| [src/index.ts](src/index.ts) | The public entry point and the services' Manifests |
| [src/services/](src/services/) | The RSS, GitHub and Gmail services: Manifest, Provider, account display, connection guide |
| [src/provider-words.ts](src/provider-words.ts) | Reading and looking up service text by the reader's language |
| [src/catalog.ts](src/catalog.ts) | Each provider's official API catalog |
| [src/provider.ts](src/provider.ts) | health / poll |
| [src/http.ts](src/http.ts), [src/refusals.ts](src/refusals.ts) | Requests and failure classification |
| [src/registration.ts](src/registration.ts) | Each plugin's build registration, Manifest and language files |
| [src/plugin.ts](src/plugin.ts) | The plugin factory in the isolated process, the source binding and the read interface |
| [assets/marks](assets/marks/README.md) | The in-package brand icons that services reference through `mark.svg_path` |
| [src/document-import.ts](src/document-import.ts) | Single-document URL validation, the official body API, and size and integrity checks |

## Local development

```bash
pnpm --filter @molis-ai/molis-work-integration-catalog typecheck
pnpm --filter @molis-ai/molis-work-integration-catalog build
```

## Development requirements

- Owns: the Provider, the authorization-method declaration, the account display and the RSS read adapter of the three services RSS, GitHub and Gmail; the account check, the source reading, the actions and the OAuth method declarations of the other services (`CATALOG_OAUTH_METHODS` in [src/oauth-methods.ts](src/oauth-methods.ts), written into the Manifest's `auth.methods` and read by the Host's interpreter, W5-11 slice 4); the local and remote MCP configuration is in [src/mcp-methods.ts](src/mcp-methods.ts) and is written into the same method declaration of the service it belongs to, and the Host interprets the catalog, the connection and the call in one shared way.
- Does not own: Source/Signal/Feed facts, secret persistence, Host business decisions.
- Public entry: `@molis-ai/molis-work-integration-catalog` (`src/index.ts`) and the subpath `/registration` (exported through `dist`; do not import deeply into `src/`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` and the vendored `@adeptify/search-evidence-layer` for the RSS source list and parser. The Provider protocol stays in this package ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Invariants:
  - Reads and outbound sends are authorized separately by the action declaration. The Host reads only the declaration, and platform code does not choose an implementation by service name.
- Run after a change: `node scripts/run-tests.mjs tests/catalog-connectors.test.ts tests/catalog-feeds.test.ts tests/catalog-trust-boundaries.test.ts tests/connector-method-directory.test.ts tests/connector-oauth-choice.test.ts tests/connector-oauth-declarations.test.ts tests/connector-provider-contracts.test.ts`
- Extra checks for the three services: `node scripts/run-tests.mjs tests/github-oauth.test.ts tests/gmail-factory-boundaries.test.ts tests/feed-connectors.test.ts tests/integration-pagination.test.ts tests/integration-registry.test.ts`, and `node scripts/run-tests.mjs tests/feed-sources.test.ts tests/feed-source-actions.test.ts tests/security-invariants-urls.test.ts tests/rss-socket.test.ts` (the socket cases need Node 24.5+ and OpenSSL, and run only in an isolated process and on temporary CA/TLS/TCP endpoints).
- Extra checks for document reading: `node scripts/run-tests.mjs tests/document-import-providers.test.ts tests/connector-document-import.test.ts`
- Related handbooks: [skills/molis-plugin-dev/integrations.md](../../../skills/molis-plugin-dev/integrations.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
