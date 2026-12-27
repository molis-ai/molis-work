# Where Molis Work connects to

Molis Work is a local-first workbench: your goals, notes and files live on your own computer. This page sets out the network requests Molis Work makes **itself**: which features go online, to which site, what they send and what limits apply. There are 17 numbered classes (class 0 is models; classes 1–17 are not model calls; the former class 6, the Casebook reference client, was removed with Casebook, and class 7 with the old Alchemist; numbers are kept and never reused).

Commands you run in the terminal panel, commands the Host runs after you approve them (such as `git push`), external Agents you start yourself, and external links you click are your own actions and are outside the scope of this page.

## At a glance

| Class | Feature | Where to | What is sent |
| --- | --- | --- | --- |
| 0 | Model, image, judgment and managed platform-credit services | The service addresses you configure in “Settings › Models” and “External connections”, plus the configured Molis AI Gateway (`/v1/ai/*` on the trusted cloud service origin) when signed in and viewing credit status or after you enable platform-credit models | This call's materials and the key the service needs (or your central Auth Bearer token for Molis platform-credit calls, never your BYOK keys). Saving model settings directly does not test the connection. When you choose to check before saving, or test a single model, one short test request may be sent |
| 1 | Service connections and tool installation | The services you connect, and the tools' official release sites and package sources | Authorization and read requests to the service. When a tool is prepared or installed, queries for package names, versions and the release files that suit this computer. |
| 2 | Feed sources (RSS, YouTube) | Feeds in the catalog, and the public RSS addresses you enter | Ordinary read requests |
| 3 | Web search (AnySearch) | `api.anysearch.com` | The search words |
| 4 | Web pages and links you name | The addresses you give | Ordinary read requests, without your credentials |
| 5 | Installed plugins granted `local:network` (Host network forwarder) | Public addresses the plugin reaches through the Host network forwarder (cloud metadata, private networks and loopback are refused) | The plugin's own HTTP(S) requests (checked against a per-worker credential and pinned to a public address) |
| 7 | (No longer used) the former Alchemist market pulse | — | Removed with the old Alchemist; the number is kept and not reused |
| 8 | Inside this computer | Loopback addresses on this computer | Never leaves your computer |
| 9 | (No longer used) the former Studio build check | — | Removed with the old Studio; the number is kept and not reused |
| 10 | DNS checks for proxy placeholder addresses | This computer's configured DNS | The target site name and the record type |
| 11 | (No longer used) on-device transcription model download | — | Removed with on-device speech transcription; the number is kept and not reused |
| 12 | Side panel browser | Pages you or the assistant open | Ordinary browser visits |
| 13 | Feed's research library source | `github.com` | `git fetch` |
| 14 | Account avatars | `*.googleusercontent.com`, `avatars.githubusercontent.com` | The browser requests the images when it shows avatars of linked accounts; no Auth token is sent, and `no-referrer` is used |
| 15 | Central account sign-in and session management (Auth v1) | The central authentication service address configured for your current environment (HTTPS in test and production, such as `https://auth.test.molis.ai`; the configured numeric loopback address in local development) | Account sign-in, verification codes and the OAuth callback exchange, session lookup and refresh, revocation at sign-out, profile, tenant and audit queries (tokens stay with the Host and are never passed to plugins or the browser) |
| 16 | Personal cloud sync (Cloudflare Worker / R2) | Only when a sync service address is explicitly configured (`MOLIS_WORK_SYNC_ORIGIN` and related settings, such as `https://work.test.molis.ai`), and you are signed in and have turned on sync for this device | Incremental change records of the collections you selected, protected private attachment chunks (SHA-256 verified, sharing the account quota the server configures), and queries for quota, retained history and trash; carries only the Auth access token, never model keys or third-party connection credentials |
| 17 | Link controller | Only the Link service selected for this build in [the deployment file](../../apps/local-host/src/link-kit/deployment.json) | Device and session signaling for the connection the person requests. The local whiteboard works offline. |

DNS uses this computer's configuration. Molis Work sends no connectivity probe to a fixed public DNS provider.

**System proxy.** Everything the local service opens itself goes out the way your computer does: through the HTTP(S) proxy set in your login shell or in System Settings, whoever started the service, and past it for the names in `NO_PROXY` (a name covers everything under it). Loopback never goes through a proxy. Where Molis Work checks an address first (services, MCP, feeds, pages, model lists, plugins' own requests), the proxy is asked for the checked address, and the site is still verified by its own name (`packages/host-base/src/pinned-http.ts`); so on a network where only the proxy can resolve outside names, those requests cannot go out, while signing in, which leaves the name to the proxy, can. When only SOCKS is configured, those requests stop and you are asked for an HTTP proxy; signing in and the account's cloud then connect directly.

## Class by class

### 0. Model, image and judgment services

- **When it goes online**: when you use the assistant, AI features in plugins, image generation or the judgment service. Saving model provider settings directly does not test the connection. When you choose to check before saving, one short request is sent only if the model provider is enabled, has an enabled text model, and its connection changed. A change includes enabling the model provider or a model, adding a model, or changing the key, connection, address, authentication method, API format, or thinking or cache settings. Only renaming a model, or only turning a model off, skips the check. You can also click “Test this model” on its own.
- **Where to**: the service address you configured yourself in “Settings › Models” or “External connections”, or — only when you sign in to a Molis account and explicitly enable the platform-credit track in “Settings › Models” — the Molis AI Gateway at `/v1/ai/{local,personal,team/<teamId>}/chat/completions` on the trusted cloud service origin configured for this release (which forwards upstream to DeepSeek on the server side; opening “Settings › Models” while signed in also reads `GET /v1/ai/status` for current space credit balance and model limits). Molis Work does not pick a BYOK model provider for you, no BYOK provider address is contacted by default, and platform-credit and BYOK tracks never silently fall back to each other. The code carries model provider addresses in three places, and the first two contact nothing before you save: (1) the one-click templates in “Settings › Models” (called `MODEL_PROVIDER_TEMPLATES` in the code): choosing a template only pre-fills the form with the address, the API format and model names that stay stable over time, never a key; for text they hold the official addresses of 8 model providers: `api.anthropic.com`, `api.openai.com/v1`, `api.deepseek.com`, `api.minimax.cn/anthropic`, `dashscope.aliyuncs.com/compatible-mode/v1`, `api.moonshot.cn/v1`, `open.bigmodel.cn/api/paas/v4`, `openrouter.ai/api/v1`; (2) the templates for image services on the same page, with the API base addresses of OpenAI and Gemini (used only after you save); (3) an environment variable path that works only in the development or test release profile and skips saving: only when a developer sets `MINIMAX_API_KEY` and no model provider is configured is `https://api.minimax.cn/anthropic` used as the text model address, and text model requests go straight there; ordinary use never reaches it. Judgment calls use the model the person chose for judgments (or their default text model) under the same endpoints above rather than a fixed vendor host.
- **Limits**: every model request goes through the one Prologue inference port of the Home. This port refuses all outbound traffic by default, and Molis Work allows exactly three kinds: models, external MCP services (the assistant and Coding calling MCP services you connected), and this computer's loopback address. Before dispatch, the grant and configuration are checked again, and a call that was cancelled or revoked is not sent. The connection check and “Test this model” also go through this port, to the address you set. The connection's key is included only when authentication needs it. When you chose to check before saving and the check fails, your input stays and an error shows, with the key masked out of the error message.

### 1. Service connections

- **When**: when you connect a third-party account in “Settings › External connections”; after that, when a connector syncs or reads documents, or when the assistant, Feed or the Artifacts library uses that connection. When you start a new project and choose a Gmail source in “Project onboarding”, Molis Work uses this connection to read your recent mail directly as onboarding material (only the last 7 or 30 days, excluding spam and deleted mail, at most 20 messages, no attachments).
- **Where to**: each service's own hosts (the catalog has dozens). The optional OAuth broker (`auth.molis.ai`, a Cloudflare Worker, used only when configured, not run on your computer).
- **Limits**: access tokens come from the connection, never from a plugin's input. A plugin's request through a connection follows redirects only within the addresses registered for that service, checks every hop again, and drops the token when the address changes; a redirect to anywhere else is not followed and is handed back to the plugin as it is. Authorization, token exchange and refresh requests do not follow redirects. Each request has a time limit.
- **Local command-line tools and MCP child processes**: some connections sign in through a command-line tool on your computer (`gh`, `hf`, `sentry`, `lark-cli` and others), and that command is what goes online. The Feishu and Lark MCP connectors start a child process on your computer: it runs the version-pinned `@larksuiteoapi/lark-mcp` installed with Molis Work (it is not downloaded on the fly with `npx`). The child process gets only the App ID, App Secret, token, the proxy and certificate variables you have already set, and basic system variables such as `HOME` and `PATH`; it does not get your model keys or other environment variables. A local MCP program you add yourself, for yourself or for a project, gets the same basics, proxy and certificates, except a proxy whose address carries a user name or password. Calls from the same caller in the same project on the same connection share one child process (different projects, different plugins and different external clients each start their own; you, your assistant and its sub-tasks, background tasks, and scheduled and automatic flows count as one caller and keep using the same connection state). It ends at once after 5 idle minutes, or when the connection is disabled or disconnected, the project is deleted, the plugin is uninstalled, you withdraw that caller's grant to use external services in the permission settings, or Molis Work closes; programs it started itself end with it (known limit: if Molis Work exits abnormally, child processes may outlive it because shutdown cleanup does not run). A grant withdrawn elsewhere (external access, the assistant's authorization policy, a plugin consent) refuses every later call, and an idle child process ends after its 5 idle minutes. Each start uses a newly created empty working directory (only your account can write to it), deleted when the child process ends: this package reads a `.env` file in its working directory, and a single proxy variable written there could change where requests carrying the App Secret go, so it never runs in a shared directory such as `/tmp`.

- **Programs a connection uses.** Molis Work does not download or install connection programs for you: you install the official command-line tool, the PowerShell module it needs, and local MCP programs yourself, following the official instructions, and Molis Work only runs the one already on this computer, so connecting causes no installation traffic. Where your own program runtimes (such as `npx` and `uvx`) fetch packages from, and from which package source, is decided by their own configuration. A local MCP program that runs isolated cannot read a file that may hold a key, `.npmrc` included, so its `npx` uses the public npm source; one that needs your own source has to have the isolation turned off for it.

### 2. Feed sources (RSS, YouTube)

- **When**: Feed pulls a source, manually or on a schedule.
- **Where to**: ready-made RSS/Atom feeds in the catalog, public RSS addresses you enter, and public YouTube channel feeds (`www.youtube.com`).
- **Limits**: allow-listed transport; a public address you enter is resolved first, and local and private network addresses are refused; requests are conditional (etag, last-modified).

### 3. Web search (AnySearch)

- **When**: when the platform's default web search uses the built-in source, once per search (one search call only, no page-by-page extraction), including manual or scheduled pulls of a Feed web-query source. When the default source is a search service you connected, the search goes to that service (class 1), not through AnySearch.
- **Where to**: only `api.anysearch.com:443/mcp`, anonymously, with no credentials.
- AnySearch reaches only a fixed anonymous HTTPS endpoint. Molis Work checks every DNS answer, pins a public address and verifies the site certificate. An answer in `198.18.0.0/15`, which a fake-IP proxy gives every name, counts as one (user decision, 2026-12-22). A direct connection also checks the socket's peer, and a proxy tunnel uses the verified numeric address. Redirects are refused; requests are capped at 64 KiB and responses at 1 MiB.
- **What is sent**: the search words (the whole sentence, not shortened).
- **When the free quota is used up**: AnySearch refuses every search. Molis Work says so where the search was asked for, in the Feed source and in Settings › External connections, and does not switch to another source. Later searches still ask AnySearch; in Settings the notice goes away once it answers again or you choose another source, and a Feed source says it until its next pull.

### 4. Web pages and links you name

- **When**: importing a web page into Shelf, or reading a link in Lingguang; and, when a Feed web-query source is pulled, reading the pages of the first few search results (Feed declares how many, currently 3) under the public-address rules.
- **Where to**: the http(s) address you give. The material reader's Bilibili adapter also contacts the fixed `api.bilibili.com` and downloads the subtitle addresses its API returns; the Xiaohongshu adapter downloads the image addresses a note lists (they must be public https). Audio and video are neither downloaded nor transcribed.
- After you paste an HTTP(S) link into the workbench, this operation can read the material at that address. A company domain may point to a private network address. To read a loopback service on this computer, the address must name `localhost`, `127.0.0.1` or `[::1]`, and every answer it resolves to must be a loopback address. Any other domain is refused if even one answer is loopback. Each redirect checks the address again, and only a redirect within the same private-network origin may keep reading the private network. A public page that redirects to a private or loopback address is refused. The assistant, scheduled actions, plugin self-calls and links found in web pages read under the public-address rules. Markdown, JSON and PDF results, and HTTP errors from the site, keep the original status code.
- Requests carry no sign-in credentials or cookies. Link-local addresses, known cloud metadata and workload credential addresses, and Molis Work's own loopback service ports are protected. Model services, MCP and OAuth endpoints each keep their own address rules; the way out is the same for all (see “System proxy”).

### 5. Installed plugins granted `local:network` (Host network forwarder)

- **When**: when a code plugin you installed and granted the `local:network` permission (built-in, generated by Plugin Studio, or installed from an outside package) makes network requests in the networked tier of `ExtensionHost`. All code plugins go through the Host network forwarder.
- **Where to**: public HTTP/HTTPS destinations the plugin reaches through the Host forwarder; ports are not allow-listed (the [`C-04`](PLUGIN-PLATFORM.md#safety-floors-c-01c-12) floor is drawn by destination address).
- **Limits**:
  - **One way out**: on macOS, Seatbelt allows only the forwarder's single numeric loopback port on this computer; on Linux, the networked tier runs under `bwrap --unshare-net` and relays through a private `0600` Unix socket that the Host holds, so the plugin cannot open an external socket directly.
  - **A separate forwarder child process and per-worker credentials**: the first time a Home starts the networked tier, it launches a separate forwarder child process with an empty environment; each worker receives its own credential (a missing or revoked credential gets `407`); only `CONNECT host:port` and plain `http:` proxy requests are accepted (anything else gets `400`).
  - **Strict public addresses and DNS-rebinding defense (`C-04`)**: local and private network domain names (`localhost`, `.internal`, `.local`, `.lan`, `.corp` and others) and every protected IP (cloud metadata, private networks, loopback, link-local, IPv4-mapped IPv6 and numeric shorthand) are refused (`403`); if any resolved answer is protected, the whole request is refused; an allowed request connects directly to the verified real public address (for a fake-IP proxy placeholder, the system DNS first confirms that every real record is public, and the connection goes directly to the real records).
  - **Revocation cuts off at once (`C-09`)**: when the permission is revoked, the plugin is disabled or uninstalled, or the Home closes, the forwarder revokes that worker's credential at once, cuts every tunnel and plain proxy request in progress, and stops requests that are still being checked from connecting.

### 7. (No longer used)

Class 7 was the Alchemist market pulse, removed with the old Alchemist; the number is kept and not given to another class.

### 8. Inside this computer

Molis Work's components talk to each other over the loopback address (`127.0.0.1`): the action gateway and the installer's health checks of local services. Nothing leaves your computer.

### 9. (No longer used)

Class 9 was the old Studio's build check downloading dependencies from npm, removed with the old Studio; the number is kept and not given to another class. The new Plugin Studio bundles on this computer and does not go online to build.

### 10. System DNS lookups when a proxy returns placeholder addresses

Molis Work looks up the target site with this computer's configured resolver. When the system returns a proxy placeholder address, a material read that is not limited to specific domains asks the system DNS for that site's A and AAAA records. Model services and AnySearch also use this path when a proxy is configured. A placeholder address that cannot be verified does not prove the target is public. When a plugin reads a domain it was explicitly granted, the existing IPv4 fake-address rule applies.

### 11. (No longer used)

Class 11 was the on-device speech transcription component downloading a model of about 626 MB; on-device speech transcription was removed, and audio and video are kept only as originals. The number is kept and not given to another class.

### 12. Side panel browser

When you type an address in the side panel browser, or the assistant works on the same page, the Chrome-family browser that Molis Work starts (headless, with its own user data directory) visits any http(s) site. The first time you type search words, you choose the search engine, and nothing is sent until you have chosen. After that, the remembered engine is used, and you can change it in settings. This service's own loopback addresses are blocked from loading; Prologue judges each look and action of the assistant, and sites follow what you allowed or blocked.

### 13. Feed's research library source

When Feed's “Research library” source syncs, Molis Work starts a `git` child process that shallow-fetches the `main` branch of `https://github.com/<owner>/<repo>.git` (`git fetch --depth=1`) into Molis Work's own cache directory, without touching your checkouts; it never opens a terminal prompt; it is limited to 120 seconds and 16 MiB of output; it reads only `sources.json`, `catalog.json`, and each package's `manifest.json`, `research.json` and `report.md`.

### 14. Account avatars

- **When**: while you are signed in, when you view a screen that shows avatars of linked third-party accounts (such as the account menu in the top bar or the account settings page), the browser loads the avatar images.
- **Where to**: Google and GitHub avatar image domains (`*.googleusercontent.com`, `avatars.githubusercontent.com`).
- **What is sent, and limits**: ordinary image requests only; no central Auth token or Molis Work credential is sent, and the `no-referrer` policy applies; no request is made when you are signed out or have no matching linked avatar.

### 15. Central account sign-in and session management (Auth v1)

- **When**: when you sign in within Molis Work (password, email or phone verification code, Google or GitHub authorization), restore or refresh an account session, view or change your profile and sign-in methods, view tenant and audit records, open the account center, or sign out and revoke the session.
- **Where to**: the central authentication service address fixed in the Host's environment configuration (in test environments such as `https://auth.test.molis.ai`; in production an HTTPS Auth domain the platform has approved; in local development the configured numeric loopback address, such as `http://127.0.0.1:8787`). The front end, plugins and business input cannot set or alter the upstream Auth address. To manage a subscription, the browser opens `/console` on the same Auth origin, and the link carries no account or credential.
- **What is sent, and limits**: only authentication transactions, session refresh and revocation, and profile, tenant and audit requests, as defined by the frozen Auth OpenAPI contract. HTTP redirects are not followed, oversized or malformed responses are refused, and writes with side effects are never retried automatically. The central access and refresh tokens are used only inside the Host's key store and in-memory session manager and are never exposed to the browser, plugins or models. Before you sign in, the sign-in page asks only for the public list of sign-in methods; when central Auth is not configured, no requests are made. Once you have signed in, your spaces, the device's own included, go on working offline.

### 16. Personal cloud sync (Cloudflare Worker / R2)

- **When**: only when you are signed in to a personal account, have entered your personal space yourself, and on this device have explicitly turned on automatic sync, clicked “Sync now”, or opened the cloud's retained history or trash (off by default; the first time a new device enters the personal space, it asks first, and no background transfer starts without your consent).
- **Where to**: the canonical HTTPS sync service address that the trusted Host environment configures explicitly (through `MOLIS_WORK_SYNC_ORIGIN` and related settings; in test environments such as `https://work.test.molis.ai`, or the local `http://127.0.0.1:8788` turned on explicitly for development). The sync service runs on Cloudflare Workers + D1 + private R2; browsers, plugins and sign-in page parameters cannot choose or override the sync target.
- **What is sent, and limits**: only incremental change records of the collections you explicitly selected in “Settings › Sync”, and protected private attachment chunks that each content owner explicitly declares (fixed 4 MiB chunks, SHA-256 verified per chunk and as a whole; structured records and attachments share the account quota the server configures; no arbitrary local folder is scanned, and no local-space data, model keys, third-party service connection credentials or original text of external AI tool sessions are uploaded). Requests carry only the current account's Auth Bearer token (or a short-lived signed read proof) and do not follow redirects; signing out, switching accounts or switching back to a local space stops in-flight sync at once. With no `syncOrigin` configured, or with device sync off, there are zero network requests.

### 17. Link controller

- The project menu and discussion toolbar open the local tools. Opening the whiteboard or saving its private draft makes no Link service request. Copying selected material to a project or attaching it to an assistant draft is a separate Work action. The person still sends the message.
- Remote control, file transfer and meetings use an isolated local window. The packaged Link controller uses its own network transport. The developer and test builds select the registered Link test service at `https://47.93.220.203/test`. Production is off unless explicitly enabled for the registered production service at `https://47.93.220.203`. Pages cannot choose a different server. The service addresses come from the Molis Link README's release channels.
- After confirmation, a meeting opens on the selected HTTPS service. The desktop app intercepts the service’s meeting exit link and returns to the local join form. In a regular browser, leaving the meeting opens the service’s online workspace. Close that tab to return to Work.
- Connecting can send the target device or meeting identifier, proof of Link authorization, connection diagnostics and WebRTC negotiation data, including network candidates. Link connections can also contact the selected service's STUN endpoints and the authorized peer. Link controls media and file consent. No Work sign-in credential, draft, project or discussion is part of the launch. A file-only connection does not request screen or audio access.

## To go online less

- If you do not connect services, add feed sources or use web search, the matching classes never happen.
- Using Molis Work requires signing in with a central account, so class 15 happens at sign-in and on session refresh; class 14 happens only if you link a third-party account that has an avatar; class 16 never happens unless you turn on cloud sync for this device.
- Model requests go only to the service you configured, never to another model provider.

## In this repository

- Any new outbound request (`fetch`, `https.request`, a networked command in a child process) first needs a class on this page, or an entry in an existing class, that states the host, the trigger, what is sent and the limits.
