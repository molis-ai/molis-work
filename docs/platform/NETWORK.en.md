# Where Molis Work connects to

[中文](NETWORK.md)

Molis Work is a local-first workbench: your goals, notes and files live on your own computer. This page lists the network requests Molis Work makes **itself**: which features go online, to which site, what is sent, and what limits apply. There are 16 numbered classes (class 0 is the model; classes 1–16 are not model calls; the former class 6, the Casebook reference client, was deleted with Casebook, and class 7 was retired with the old Alchemist; the other numbers stay).

Commands you run in the terminal panel, commands the host runs after you approve them (such as `git push`), external agents you start yourself, and external links you click are your own actions and are not covered here.

> For maintainers: any new outbound request (`fetch`, `https.request`, a networked command in a child process) needs a class on this page first, or an entry in an existing class, with host, trigger, what is sent and the limits. Initially checked against `main` on 2026-10-09; class 0 was re-checked on 2026-10-10 against `06a64c98c`; classes 14–16 (account avatars, central Auth V2 service, and personal cloud sync via Cloudflare Worker/R2) were added on 2026-11-26 against `2ca43ef58f`; class 5 was updated for the batch `129-4` host network forwarder (the legacy Studio `hostNetwork` path was retired in `113-5`).

## At a glance

| Class | Feature | Where to | What is sent |
| --- | --- | --- | --- |
| 0 | Model, image and judgement services | The service addresses you configured in Settings › Model settings and Service connections | The material for this request and your key (only to the service you configured); saving model settings adds one short connectivity check |
| 1 | Service connections and tool installation | The service you connect and the tool's official release sites and package sources | Authorization and read requests go to the service. Preparing or installing a tool requests package names, versions and releases for your computer. |
| 2 | Feed sources (RSS, YouTube) | Catalog feeds and the public RSS addresses you enter | Ordinary read requests |
| 3 | Web search (AnySearch) | `api.anysearch.com` | The search words |
| 4 | Pages and links you name | The addresses you give | Ordinary read requests, without your credentials |
| 5 | Installed plugins with `local:network` (Host network forwarder, 129-4) | Public HTTP(S) destinations reached via the Host forwarder (cloud metadata, private and loopback targets refused) | The plugin's own HTTP(S) requests, authenticated per worker and pinned to verified public addresses |
| 7 | (no longer used) the former Alchemist market pulse | — | Removed with the old Alchemist; the number is kept and not reused |
| 8 | On this machine | Loopback addresses | Never leaves your computer |
| 9 | (no longer used) the former plugin studio build check | — | Removed with the old studio in 113-5; the number is kept and not reused |
| 10 | System DNS checks for proxy placeholders | Configured system DNS | Target site name and record type |
| 11 | (No longer used) On-device transcription model download | — | Removed with on-device transcription in batch 112; the number is not reused |
| 12 | Side-panel browser | The pages you or the assistant open | Ordinary browser visits |
| 13 | Feed research-library source | `github.com` | `git fetch` |
| 14 | Account avatars | `*.googleusercontent.com`, `avatars.githubusercontent.com` | Browser image requests when showing linked account avatars; no Auth token and no referrer |
| 15 | Central account login & session management (Auth v1) | Your environment's configured Auth service origin (HTTPS in test/production, e.g. `https://auth.test.molis.ai`; numeric loopback in local dev) | Sign-in/verification/OAuth callback exchange, session read/refresh, logout revocation, profile, tenant and audit queries (tokens stay inside the Host, never exposed to plugins or the browser) |
| 16 | Personal cloud sync (Cloudflare Worker / R2) | Only when a sync origin (`MOLIS_WORK_SYNC_ORIGIN`, e.g. `https://work.test.molis.ai`) is explicitly configured and you sign in and opt this device in | Incremental changes for collections you explicitly select, SHA-256-verified private attachment chunks (within the shared, server-configured account quota), and quota/retained-history/trash queries; carries only your Auth access token, never model keys or third-party connection credentials |

DNS follows your system configuration. Work does not send a separate connectivity probe to a public resolver.

## Class by class

### 0. Model, image and judgement services

- **When:** you use the assistant, a plugin's AI feature, image generation, Functions, and so on; and when you save a provider in Settings › Model settings and that save changes how Molis Work reaches the provider (a new key or connection, the address, the API format, the thinking or cache settings, or a model added or turned back on), Molis Work first sends **one connectivity check** to that provider's address: a very short test request carrying the key you typed or the key of the connection you chose. A save that does not change how the provider is reached (a rename, one model switched off) sends no check. The "test this model" button beside each model sends the same kind of test request.
- **Where to:** the service address you configured in Settings › Model settings or Service connections. Molis Work does not pick a model vendor for you, and no vendor's address is contacted by default; the code carries vendor addresses in three places, and the first two contact nothing before you save: (1) the one-click templates in Settings › Model settings (`MODEL_PROVIDER_TEMPLATES` in the code): choosing a template only pre-fills the form with the address, the API format and a model name that stays put, never a key; it holds eight vendors' official addresses: `api.anthropic.com`, `api.openai.com/v1`, `api.deepseek.com`, `api.minimax.cn/anthropic`, `dashscope.aliyuncs.com/compatible-mode/v1`, `api.moonshot.cn/v1`, `open.bigmodel.cn/api/paas/v4` and `openrouter.ai/api/v1`; (2) the image connection form pre-fills the API base URL of the OpenAI or Gemini preset when you choose it (it is used only once you save it); (3) an environment setting available in the dev and test release profiles: only when a developer sets `MINIMAX_API_KEY` and no model provider is configured, `https://api.minimax.cn/anthropic` is used as the text model address and text model requests go straight to it; ordinary use never reaches it. The judgement service (Functions) uses `api.typesafe.ai`.
- **Limits:** every model request goes through the Home's one Prologue inference port. The port denies all outbound traffic by default and Molis Work allows exactly three: models, external MCP services (the assistant and Coding calling the MCP services you connected), and loopback. Authorization and configuration are checked again before sending; a cancelled or revoked call is not sent. Neither the connectivity check on save nor the "test this model" button uses that resident port: they run the same Prologue code with the same three allowances, from a short-lived instance that is discarded afterwards, and have no per-call authorization re-check. The check goes only to the address you entered; if it fails nothing is saved, and the message never contains the key.

### 1. Service connections

- **When:** you connect a third-party account in Settings › Service connections; later when a connector syncs or reads a document, or the assistant, Feed or the artifact library uses the connection. When you start a new project and pick a Gmail source in the project setup, Molis Work reads your recent mail directly with that connection as starting material (only the last 7 or 30 days, spam and deleted excluded, at most 20 messages, no attachments).
- **Where to:** each service's own host (the catalog has dozens). An optional OAuth broker (`auth.molis.ai`, a Cloudflare Worker, used only when configured, not running on your computer).
- **Limits:** the access token comes from the connection, never from a plugin's input; a plugin's request through a connection follows a redirect only within the service's registered addresses, each hop checked again and the token left behind when the address changes; a redirect anywhere else is not followed and comes back to the plugin as it is; authorization, token and refresh requests do not follow redirects; each request has a time limit.
- **Command-line tools and MCP child processes:** some connections log in through a command on your computer (`gh`, `hf`, `sentry`, `lark-cli`, ...), and that command is what goes online. The Feishu and Lark MCP connector starts a child process on your computer: it runs the version-pinned `@larksuiteoapi/lark-mcp` installed with Molis Work (no more `npx` download at run time), and the child receives only the App ID, App Secret, token, the proxy and certificate variables you already set, and basic system variables such as `HOME` and `PATH`. It does not receive your model keys or other environment variables. Calls on one connection by the same caller in one project share one child (each project, each plugin and each outside client gets its own; you, your assistant and its subtasks, background tasks, and scheduled and automated flows count as one caller and keep using the same connection state), which ends after 5 idle minutes, as soon as the connection is disabled or disconnected, the project is deleted, the plugin is uninstalled or you withdraw that caller's permission to use outside services in permission settings, or when Molis Work closes; any program it started ends with it (if Molis Work exits abnormally it cannot end them yet; that is being fixed). A permission withdrawn elsewhere (outside access, the assistant's authorization policy, a plugin agreement) refuses every later call, and an idle child ends after 5 idle minutes. Each start runs it in a newly created empty working directory that only your account can write to and that is deleted when the child ends: the package reads a `.env` file from its working directory, and a proxy variable written there would change where requests carrying the App Secret go, so it never runs in a shared directory such as `/tmp`.

- **Programs a connection uses.** Molis Work does not download or install them for you: you install the official command-line tool, the PowerShell module it needs, or a local MCP program yourself from the official instructions, and Molis Work only runs the one already on your computer, so connecting causes no installation traffic. Where your own program (such as `npx` or `uvx`) fetches packages from when it runs is decided by its own settings.

### 2. Feed sources (RSS, YouTube)

- **When:** Feed pulls a source, manually or on a schedule.
- **Where to:** catalog RSS/Atom feeds, the public RSS addresses you enter, and public YouTube channel feeds (`www.youtube.com`).
- **Limits:** allow-listed transport; a public address you enter is resolved first and local or internal addresses are refused; conditional requests (etag, last-modified).

### 3. Web search (AnySearch)

- **When:** each search through the platform web search when its built-in source is the default (one search call, no page extraction), including a Feed web-search source pulled manually or on a schedule. When the default is a search service you connected, the search goes to that service (class 1), not to AnySearch.
- **Where to:** only `api.anysearch.com:443/mcp`, anonymous, without credentials.
- AnySearch uses one anonymous HTTPS endpoint. Work checks every DNS answer, pins the connection to a public address and verifies the site certificate. A direct connection checks its peer. A proxy tunnels to the checked numeric address. Redirects are refused. The request limit is 64 KiB and the response limit is 1 MiB.
- **What is sent:** the search words, whole and not shortened.

### 4. Pages and links you name

- **When:** you import a web page into Shelf or read a link in Lingguang; and when a Feed web-search source is pulled, the pages of the first search results (Feed declares how many, now 3), read under the public-address rules.
- **Where to:** the http(s) address you give. The material reader's Bilibili adapter also contacts the fixed `api.bilibili.com` and downloads the subtitle addresses it returns; the Xiaohongshu adapter downloads the image addresses the note lists (public https only). Audio and video are neither downloaded nor transcribed.
- The workbench paste field can read the exact HTTP(S) link you submit. A company name may resolve to a private address. A loopback service must be named explicitly as `localhost`, `127.0.0.1` or `[::1]`, with only loopback answers. A loopback answer for any other name stops the request. Each redirect is checked again. Private access continues only within the same private origin. A public page cannot redirect to a private or loopback address. Assistants, scheduled actions, plugin self-calls and links found in a page use the public-address policy. Markdown, JSON and PDF imports and HTTP failures carry the site’s HTTP status.
- Requests omit credentials and cookies. Link-local addresses, known cloud metadata and workload credential endpoints, and Work’s own loopback service ports stay protected. Private model, MCP and OAuth endpoints have their own policies. Document and AnySearch requests honor the system HTTP(S) proxy and `NO_PROXY`. If a destination requires a proxy and only SOCKS is configured, the request stops and the workbench explains how to switch to an HTTP proxy.

### 5. Installed plugins with `local:network` (Host network forwarder, 129-4)

- **When:** any installed code plugin (built-in, Studio-authored, or third-party package) that holds `local:network` makes outbound network requests inside the networked `ExtensionHost` tier. The legacy Studio-only `hostNetwork` path was retired with the old Studio in `113-5`; all code plugins now share the batch `129-4` Host network forwarder (see [`S-plugin-network-forwarder`](../system/security-invariants/S-plugin-network-forwarder.md)).
- **Where to:** public HTTP/HTTPS destinations requested by the plugin through the Host forwarder; ports are not allowlisted (`C-04` enforces destination address boundaries).
- **Limits:**
  - **Single confined egress:** macOS Seatbelt permits outbound connections only to the forwarder's numeric loopback port; Linux network tiers run under `bwrap --unshare-net` and relay over a Host-owned private `0600` Unix socket so plugins cannot open direct external sockets.
  - **Dedicated forwarder subprocess & per-worker credentials:** each Home starts an isolated empty-environment forwarder subprocess on first networked-tier launch; each worker receives a distinct credential (missing or revoked credentials return `407`), and only `CONNECT host:port` and plain `http:` proxy requests are accepted (`400` otherwise).
  - **Strict public-address & anti-DNS-rebinding (`C-04`):** local/private hostnames (`localhost`, `.internal`, `.local`, `.lan`, `.corp`, etc.) and protected IP ranges (cloud metadata, RFC 1918/ULA private ranges, loopback, link-local, IPv4-mapped IPv6, and numeric shorthands) are refused (`403`). If any DNS answer is protected, the entire request is refused; allowed requests connect directly to the verified public IP (fake-IP placeholders are likewise resolved via system DNS and connected only to verified public records).
  - **Immediate teardown on revocation (`C-09`):** revoking `local:network`, disabling/uninstalling the plugin, or closing the Home immediately revokes that worker's credential, terminates all open tunnels and in-flight proxy requests, and blocks pending checks from connecting.

### 7. (No longer used)

Class 7 was the Alchemist market pulse, removed with the old Alchemist in batch 44B; the number is kept and not given to another class.

### 8. On this machine

Molis Work's own components talk over loopback (`127.0.0.1`): the action gateway, the installer's health check of the local service, and the debugging ports of the side-panel browser and the studio preview browser. It never leaves your computer.

### 9. (No longer used)

Class 9 was the old plugin studio's build check downloading dependencies from npm, removed with the old studio in 113-5; the number is kept and not given to another class. The new studio bundles on this machine and does not go online to build.

### 10. System DNS for placeholder addresses

Work resolves the requested site using the machine’s configured resolver. If the system lookup gives a proxy placeholder, an unrestricted document read checks the A and AAAA records for that name. Model services and AnySearch use the same records when a proxy is configured. An unverified placeholder cannot establish a public destination. A plugin reading an explicitly permitted domain retains its existing IPv4 fake-IP rule.

### 11. (No longer used)

Class 11 was the on-device speech-to-text component downloading a model of about 626 MB; batch 112 removed on-device transcription, and audio and video are now kept as originals only. The number is kept and not given to another class.

### 12. Side-panel browser

When you type an address in the side-panel browser, or the assistant works on the same page, the Chrome-family browser Molis Work starts (headless, with its own user-data directory) visits any http(s) site; the first address-bar search asks you to choose an engine before sending the query. Later searches use your saved choice, which you can change in Settings. The service's own loopback addresses cannot be loaded; each look and action of the assistant is judged by Prologue, and sites follow your allow and block decisions.

### 13. Feed research-library source

When the Feed "research library" source syncs, Molis Work starts a `git` child process that shallow-fetches the `main` branch of `https://github.com/<owner>/<repo>.git` (`git fetch --depth=1`) into Molis Work's own cache directory, without touching your checkouts and without ever prompting; 120 seconds, 16 MiB of output; it reads only `sources.json`, `catalog.json` and each package's `manifest.json`, `research.json` and `report.md`.

### 14. Account avatars

- **When:** while signed in, the browser loads linked third-party account avatars displayed in the account menu or account settings.
- **Where to:** Google and GitHub avatar hosts (`*.googleusercontent.com`, `avatars.githubusercontent.com`).
- **What is sent and limits:** ordinary browser image requests with `no-referrer` and no Auth tokens or Molis Work credentials. Never triggered when signed out or when no linked avatar is shown.

### 15. Central account login and session management (Auth v1)

- **When:** when you sign in (password, email/SMS verification code, or Google/GitHub OAuth), restore or refresh a session, read or update your profile and login methods, check tenants and audit events, open the account console, or sign out and revoke sessions.
- **Where to:** the fixed central Auth origin configured for your environment (`horizontal/account`; HTTPS in test/production such as `https://auth.test.molis.ai`, or configured numeric loopback such as `http://127.0.0.1:8787` in local development). Neither the browser, plugins, nor business input can choose or override the Auth URL. Subscription management opens `/console` on that origin without identity or credentials in the link.
- **What is sent and limits:** only operations defined in the pinned Auth OpenAPI contract (authentication transactions, session refresh/revocation, profile, tenant and audit queries). Redirects, malformed schemas, and oversized bodies are rejected; mutating requests are never auto-retried. Central access and refresh tokens remain inside the Host secret store and in-memory session manager and are never exposed to the browser, plugins, or models. When unconfigured or signed out, no requests are sent and local spaces remain completely offline.

### 16. Personal cloud sync (Cloudflare Worker / R2)

- **When:** only after you sign into a personal account, enter your personal space, and explicitly opt this device into automatic sync or click "Sync now" / inspect cloud retained history or trash (disabled by default; a new device asks before any background transfer).
- **Where to:** the canonical HTTPS sync service origin explicitly configured on the trusted Host (`modules/sync-replication` and `apps/sync-worker` via `MOLIS_WORK_SYNC_ORIGIN`, e.g. `https://work.test.molis.ai`, or explicit local dev `http://127.0.0.1:8788`). The sync service runs on Cloudflare Workers + D1 + private R2; browser pages, plugins, and login parameters cannot choose the destination.
- **What is sent and limits:** only incremental changes for the collections you explicitly select in Settings › Sync plus owner-declared private attachment chunks (fixed 4 MiB chunks with per-part and full SHA-256 verification under a shared, server-configured account quota). Local-space data, arbitrary local folders, model API keys, third-party connection credentials, and external AI session transcripts are never uploaded. Requests carry only your Auth Bearer token (or short-lived signed read proof) and never follow redirects; signing out, switching accounts, or returning to a local space immediately cancels in-flight sync. With no sync origin configured or device sync off, zero requests are sent.

## To go online less

- Do not connect services, add feed sources, or use web search, and the matching classes do not happen.
- Using Molis Work requires signing in with a central account, so class 15 happens during sign-in and session refresh; class 14 happens only if you link a third-party account with an avatar; leaving device cloud sync disabled (the default) prevents class 16.
- Model requests go only to the service you configured, never to another vendor.
