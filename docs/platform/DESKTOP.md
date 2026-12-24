# Desktop app and the Tauri boundary

Public package: `@molis-ai/molis-work-app-desktop`

## 1. In plain words

The desktop app is Molis Work's "shell and control panel" on macOS. It opens windows, starts the local service, puts an icon with only “Open Molis Work” and “Quit Molis Work” in the menu bar, and reconnects when the local service is briefly unavailable. It does not decide whether a Goal is done, does not store a project's formal facts, and does not copy the business rules of Feed, Session or any other Module.

For example, when a plugin that declares `terminal:run` opens a terminal in one of its own commands:

1. The plugin calls the platform's terminal service (`services.terminal`); the platform lets the call through according to the plugin's declaration and the caller's grant.
2. The platform builds the command and the environment variables from a recipe, starts the process in a working folder linked to the project or in the plugin's owner-files folder, and records the terminal (`terminal_panels`). When the grant is revoked, or the plugin is disabled or uninstalled, the platform ends the live process at once.
3. The page's terminal only attaches, types and resizes through the protected `/pty` WebSocket; this channel starts no process. The desktop app has no part in this flow; the Tauri adapter controls windows and native entry points.

The layer of work terminals opened per object is removed. The person's entry point to work terminals lives in the personal assistant (see the terminal launcher notes below).

## 2. How it works with other boundaries

- The Projects Module owns only a project's identity and formal facts. Terminal records belong to the platform's terminal service and do not enter the Projects Module.
- The Private Work Context owns Runtime workspace links and binding maps (the old Work Session is retired; external AI sessions belong to the external sessions service). A terminal record keeps only an alias from the terminal to a stable work context.
- The Runtime Host owns the generic Runtime stream, reconnection and interruption.
- The Workbench provides the shared page shell, and the Local Host injects theme and language. The address carries no desktop parameter and the Host does not tell desktop requests apart: one address renders the same HTML in the desktop app and in a browser. The desktop mark is injected only into the main frame; a plugin's `srcdoc` frame never gets it. All of the desktop's native text (the menu bar and its tooltip, the Drop Wheel, the native macOS folder picker panel, Shelf notifications, the sample and the button of a system banner, the startup failure placeholder page and launcher errors) comes from the `NativeLanguage` word package projection and the Home language preference (`zh`, `en` and `ja`, extensible to N languages). When the language changes, `native_set_locale` updates the menu items, the menu bar status title and the tooltip.
- The Feed plugin owns the redaction rules for outside content; the desktop app copies no business or redaction rules.

## 3. What the desktop app does today

The desktop app keeps these existing capabilities:

- Starting the desktop app, hiding on close, restoring the window and reconnecting to the local service.
- The workbench terminal connects to the local Host, which manages the terminal process through the runtime service.
- Open, quit, reopen and close the desktop window.
- The menu bar icon (“Open Molis Work” and “Quit Molis Work”), the theme, and the `NativeLanguage` projection in Chinese, English and Japanese (`native_set_locale` refreshes the menu items, the status title, the tooltip and the edge wheel at once; the startup failure page reads the language preference saved in the Home). The menu bar's work capsule is removed: it drew only Goals' content, and because plugins are equals, the shell no longer speaks for one plugin.
- Version comparison, upgrade install and owned-service configuration repair for the built-in Molis Work Runtime.
- An explicit permission allowlist for Tauri commands.
- Output of the local service: the service the desktop app starts writes its stdout and stderr straight to the Home's `logs/desktop-host.log` (folder 0700, file 0600, append only). Above 5 MiB its content moves to `desktop-host.log.1` and the file starts empty again; there are at most two files. The menu bar has “Open log folder”. The desktop app itself writes nothing into the log ([`C-02`](PLUGIN-PLATFORM.md#safety-floors-c-01c-12)).
- Startup environment: when the app is opened from the Finder or the Dock, it reads only a fixed list of names from the login shell (`PATH`, `HTTP(S)_PROXY`, `ALL_PROXY`, `NO_PROXY` and their lower-case forms, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `OLLAMA_HOST`, and the data folders of external AI tools `CODEX_HOME`, `XDG_CONFIG_HOME`, `GH_CONFIG_DIR`, `GH_HOST`); a name the shell does not have comes from the app's own environment. When no proxy is set anywhere, it takes the system proxy (the HTTP/HTTPS proxy from `scutil --proxy`; loopback addresses bypass the proxy. When only SOCKS is configured, nothing is passed on, because the Host's HTTP client cannot use SOCKS, and connections stay direct). Names outside the list are never read from the login shell (`C-06`). When the desktop app starts the service, it clears the environment first and puts back only an allowlist: `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`, `LC_*`, `SSH_AUTH_SOCK` (the ssh-agent for terminals), `NVM_DIR`, `NVM_BIN`, `MOLIS_WORK_DEVELOPER_MODE`, `MOLIS_WORK_DEBUG`, plus the 17 names above. The desktop app sets `MOLIS_WORK_HOME` itself. A name that looks like a credential (`*_API_KEY`, `*_SECRET`, `*_TOKEN`) is never passed on, even under the `LC_*` prefix. No other variable the app started with (other `MOLIS_WORK_*`, `NODE_OPTIONS`, `DYLD_*` and so on) reaches the service.
- The edge wheel (`drop_wheel*.rs`): resting at the right edge of the screen with something dragged from any app opens half a ring of places. Shelf keeps it, Assistant puts it into the message box without sending anything (what cannot go there, a sensitive file included, stays on the Shelf and the page says why), More opens Molis on the Shelf with it. Between them stand up to four entries of the plugins that take files in the space the main window shows (`intake.accepts`, listed by `GET /api/contextual/places`): letting go makes the item there at once (`POST /api/contextual/hand-over`), its file stays on the Shelf, and Undo takes both back. For an entry that needs only the name (`name_only`), what the Shelf cannot copy (a folder over 32 MB, an empty file, one that cannot be read) is kept there by its name alone, and goes again when the entry does not take it; dropped on the Shelf itself it is still refused, since the person would take it for a copy. The wheel places things and never runs a recipe. The menu bar icon and the open Shelf take drops too. “Settings › Shelf” turns the wheel off.
- The shell's own card (`native_card_macos.rs`): what happened while another app is in front (a drop's result with Undo, a failure and its reason, a missing permission) is said on a small card in the corner of that screen. It takes no focus and does not bring up the main window.
- Global shortcuts (`shelf_hotkeys*.rs`): show the Shelf, keep the front browser's page, keep the selected files. Only the last one needs Accessibility, and only outside Finder. Without it that shortcut says so once on the card and then stays quiet; the others are unaffected. Reading a page needs permission to control that browser; Arc and Firefox cannot be read.
- Window and zoom: the “View” menu has “Actual Size” ⌘0, “Zoom In” ⌘+ and “Zoom Out” ⌘-. The zoom level, the window position, size and maximized state are kept in `config/desktop.json` and restored as they were the next time the app opens; a position that is no longer on any display falls back to the default position. Each entry of `config/desktop.json` is read on its own, writing one entry leaves the others alone, and the file is never refused because of its format version.
- One desktop per Home: the desktop app holds the Home's `run/desktop.lock` and waits on `run/desktop.sock`. Opening the same Home again makes the desktop that is already running bring its window to the front, and the new one quits. Isolated test Homes each have their own lock and can run at the same time.
- External links: besides http and https without a user name or password, strictly formed `mailto:` links pass (one or more plain addresses whose local part contains only `[A-Za-z0-9._+-]`; the link is rebuilt from what it says, keeping only `subject`, `body` and a `cc` made only of plain addresses, and `attach`, `bcc` and every other field are dropped). `javascript:`, `file:`, `data:` and addresses with credentials are still refused (`C-03`). The link goes by absolute path to the system opener (`/usr/bin/open` on macOS, `/usr/bin/xdg-open` on Linux and others), and the call returns at once without blocking IPC.
- Dock and full screen: clicking the Dock icon, choosing “Open Molis Work” in the menu bar or starting the app again restarts the service if it has stopped, and restores the window if it is hidden or minimized. Closing the window in full screen leaves full screen first and waits for the system transition before hiding, so no black empty desktop is left behind.
- Choosing files: in a plugin page's file picker, each search result shows the folder it is in under the file name (counted from the home folder), and “Choose in Finder…” opens the system file chooser. A chosen file joins the allow list like a search result and can be read for 5 minutes. Files in the Home cannot be chosen (`C-03`). A file under `~/.ssh` or a real `.env` file that the person chooses themselves can still be chosen.
- System banners and the number on the Dock (`system_notices*.rs`, 125-3b): the shell listens to the Host's event stream and, whenever something that waits on the person changed, reads `GET /api/notifications/system`. The Host decides everything there: how many the Dock counts, which banners are due, their words, and what is still to be looked at. The shell adds no rule of its own.
  - **Who shows a banner.** Each one is claimed once (`banners` of `POST /api/notifications`), by a window or by the shell. While the system shows the app's notifications, the desktop's windows leave the banners to it, also when the window is in front, because only the system knows whether Do Not Disturb is on. A window claims, without showing it, what the person has before them; it has 1.5 seconds for that (`WINDOWS_FIRST_MS` in `apps/local-host/src/notifications/list.ts`). A browser window shows its own as before.
  - **Do Not Disturb** holds back what is posted, sound included; the number and the list go on. macOS tells an app neither that it is on nor until when without an entitlement this app does not have, so the page does not say so.
  - **Asking.** The system asks the person when the first banner is due that no window in front of them shows, or when they press “Try it” in Settings › Notifications; while they said no, and in front of them until they answer, the window shows the banners. The page then says what is missing and opens the right page of System Settings.
  - **Pressing one** brings the window forward (or starts the Host, or the app) and the page goes where the row in the list goes; the shell hands the notification's id over once (`system_notice_pressed`). “In an hour” puts it off without a window.
  - **Taking down.** What was seen, done or is no longer news leaves Notification Center too, and after signing out all of it does, with the number.
- Talking to the local service: the account bridge, the Shelf and work-preparation uploads share one HTTP/1.1 client. Each request first checks, on the same connection, that the service holds this Home's control key, and only then sends the token and the content.

The desktop app has no separate Tauri Keychain adapter either. The Local Host wires the platform's secret and credential backend in one place through `FileSecretStore`: on macOS the `keychain+aes-gcm` backend is on by default, and isolated tests and explicit file mode write to `security/secrets.json` with `MOLIS_WORK_SECRET_BACKEND=file`. Features that do not exist are not presented as if they had been brought over.

## In this repository

### What each part of the code owns

| Path | Owns | Does not own |
| --- | --- | --- |
| `apps/desktop/src/shell.ts` | The desktop script in the page: in the app's own window, it puts the native layout mark on the page and connects the bridges for the native account, external links and the Shelf | Rendering page business; addresses and server rendering do not tell desktop from browser |
| `apps/desktop/adapters/tauri/` | Windows, the menu bar, starting and recovering the local Web service | Module business rules |
| `apps/local-host/src/catalog-lookup.ts` | The current clean v1 contract of the catalog database (the retired `goal_desktop_panels` and `goal_desktop_panel_aliases` are not in the baseline) | The desktop app no longer creates these two tables; current terminal records are held by the platform's `terminal_panels` |
| `apps/desktop/src-tauri/` | Cargo/Tauri configuration, permissions and packaged resources | Desktop business source code |

The old `src/desktop/` and `src/web/desktop-shell.ts` are removed; callers use `@molis-ai/molis-work-app-desktop`.

More code notes:

- Every terminal on this machine is started and recorded by one launcher, `apps/local-host/src/terminal-launch.ts`: a plugin's (`plugin-terminal-service.ts` adds the plugin's own authority), an imported Character run in an external tool (`character-runs.ts`), and the person's own terminal in an Assistant conversation (`assistant/assistant-terminal.ts`, S-assistant-terminal).
- The terminal client in `apps/workbench/src/terminal/index.ts` connects to `apps/local-host/src/pty-socket.ts`. The PTY is managed by `horizontal/runtime-host`.
- Native desktop text: **never add a language boolean switch (such as the retired `ENGLISH: AtomicBool`)**, and never show people internal words or developer commands such as `宿主`, `Runtime payload` or `pnpm install:local`.
- The service environment allowlist is `ALLOWED` in `runtime_env.rs`. The 5-minute window for a chosen file is `ADMIT_TTL` in `selected_file.rs`. The one HTTP client to the local service is `loopback_http.rs`. The secret store is `packages/storage/src/adapters/file-secret-store.ts`.
- When app self-update is built, it comes in as a controlled adapter under `apps/desktop/adapters/tauri/`; the permission policy and business decisions still belong to the formal owner that calls the adapter.

#### How the desktop window recognizes itself

- When the main window is created, the Tauri `initialization_script` injects one line of marking (`NATIVE_WINDOW_MARK` in `apps/desktop/adapters/tauri/src/main.rs`): before any page script runs, it sets `globalThis.molisWorkNativeDesktop = true` and puts `data-native-desktop="true"` on `<html>`. It is injected only into the main frame.
- The desktop script in the page head (`NATIVE_DESKTOP_BOOTSTRAP_SCRIPT`) recognizes only this mark. Only with the mark does it add the native layout and the window safe area; only with the Tauri bridge (`__TAURI__`) does it connect the native account, external links, the Shelf and full-screen sync. In a browser it does nothing.
- The window drag region attribute (`data-tauri-drag-region`) is always written and has no effect in a browser. Native controls that exist only on the desktop are rendered with the page, hidden by default, and shown by the page script when the Tauri bridge is present.
- Styles key only off `html[data-native-desktop="true"]`; no second copy goes on `body`.

### Retirement and release status

The original mixed Tauri `main.rs` is split by role: windows, menus, services, panels and so on. The old Desktop forwarding, the Catalog panel compatibility methods and the Web Capsule files are all removed, and the native capsule window is removed too. The old panel service, the launch recipes and the retired `goal_desktop_panels` table are all removed. Plugin terminals are carried by the platform's terminal service and `terminal_panels`; Session and Runtime rules belong to their owners.

`apps/desktop/src-tauri/` keeps the Cargo/Tauri release configuration and resources. The final App, DMG, zip and ad-hoc signature have been built; the DMG was installed into a temporary folder, started for real and quit, and the original service was restored. The installed copy in use was not upgraded, and there has been no Developer ID notarization and no public release.

### Verification limits of the native fixes

The Shelf hotkeys that grab a web page or collect files capture the original frontmost app on the main thread; the browser read is fixed to that app's bundle and the copy event to its pid. Processes, network, file IO and waiting for a copy run on a worker; AppKit operations and showing the result go back to the main thread; a collection already in flight is not started twice. A file copy saves every pasteboard item and type and reads the first new version it can observe; with no change it does not read the old file, and restoring changes only a pasteboard that still holds the captured version, so a later copy wins. The regression tests for full types, URLs with Chinese characters or spaces, no copy at all and interleaved writes are in `shelf_clipboard_macos.rs`. They use only a separately named pasteboard and repository fixtures and never touch the person's general pasteboard.

The hands-on check of hotkey IO has to be scheduled as a native session: an isolated Home, a service on port 4173 confirmed to belong to the fixture, and a controlled web page and temporary files in a separate browser profile. Delay the web page request, the automation and the Host response, and check that main/toggle still respond during a collection, that the result matches the original app, that a timeout is readable and that nothing is stored twice. This check must not borrow the person's real tabs, clipboard, files or credentials; the copy branch is tested only with the named pasteboard above. Moving source code to a worker, a Cargo build or ordinary browser tests cannot replace this evidence that the window stays responsive. Install and packaging acceptance for these fixes is recorded separately; the earlier desktop acceptance does not automatically cover them.
