# Plugin UI

Product aesthetic: **Soft Workbench** — one continuous white paper sheet lifted from a misty-blue desk, deep ink-teal primary action, calm hierarchy. Never default to noisy dashboards, card walls, or admin chrome. Start from the single object the person is focused on, then design information density around it. Full specification: [`DESIGN.md`](../../DESIGN.md) and [`molis-design-ui`](../molis-design-ui/SKILL.md).

<!-- studio-quality-bar -->
<a id="quality-bar-all-plugins"></a>
## Quality Bar (All Plugins)

All plugins (official built-in, Studio-authored, and externally installed) share one craft bar and one lazy-loaded `srcdoc` iframe renderer (mounting only currently visible split panes):

- **Use the UI catalog only** (`/__ui/catalog`, `mw-*`): Never invent duplicate button, input, select, or dialog dialects; add genuinely reusable controls to the catalog first.
- **Cover all three states**: Centered empty state (icon, concise title, plain next step, secondary action when header already owns the primary CTA), loading skeleton past `250ms` (never blank flash), and error state (plain reason, preserved input, recovery action).
- **One primary action per plane**: One ink-teal `.mw-btn--primary`; paper-bordered `.mw-btn--secondary` (`--paper` + `--line-strong`). Confirm irreversible actions via `host.confirm({ title, body, confirmLabel, tone: "danger" })` (Cancel left, concrete verb right).
- **Plain-language copy**: Follow the five rulers in [text-and-appearance.md](text-and-appearance.md#writing-ui-copy) for non-technical readers — specific imperative verb buttons, zero raw error codes/field names/AI jargon (`host`, `cursor`, `provider`, `caller`, `runtime`, `agent`, `prompt`), US English Sentence case + contractions (`isn’t`/`hasn’t`), polite Japanese `です・ます`, corner brackets `「…」` (`zh`/`ja`) or curly quotes `“…”` (`en`), and ` › ` path separators.
- **On-demand help & pre-action facts (`/__ui/catalog#on-demand-help`)**: Tuck background guidance behind "Help" (`manifest.ui.help`, or truthful Host fallback from declared capabilities; opening never clears input and `Esc` returns focus). Keep permissions, external sends, model/image billing, and irreversible consequences directly visible before the action button via `.mw-facts` (`renderPreActionFacts`) — never hidden inside collapsed help.
- **Hierarchy & Six Laws of Alignment**: `600` headings, `500` controls/rows, `400` body (F1 Sans+CJK, zero CJK tracking). Align to shared axes, `44px` inset dividers, `tabular-nums`, concentric radii; use `.mw-section-well` / `.mw-inset-group` instead of nested white cards; prefer icons + color over verbose status prose.
- **Semantic color only**: `--nav-active` or ink-teal for selection; `--accent` for focus/links/in-progress; `--amber` strictly for "your turn"; no plugin brand fills or business gradients.
- **Shadows lift overlays only**: Menus, popovers, dialogs, toasts lift with `--lift-2`/`--lift-3` (no heavy borders); dark sheets define elevation with `1px --edge-highlight`.
- **No duplicate title bar**: The workbench tab strip already names the plugin — show a top plugin title only in standalone/preview mode.
- **Light & dark parity**: Semantic tokens only; inspect both modes.
- **Flash-free deterministic feedback**: Use `window.molisBusy` (`250ms` silent threshold), `window.molisAutosave`, `window.molisOptimisticToggle`, and `window.molisListTransition` / `window.molisReflow`.
- **Single toast style**: Use `.mw-toast` (`renderToast`) with `data-mw-state="done|failed"` (`is-error` subtle shake) and `.mw-toast__action` for Undo/next step; position with `inset-inline: 0; margin-inline: auto` (not `transform`) without overriding colors, radius, or motion.
- **Reuse shared mechanisms** (all built into workbench, plugin frames, and side views):
  - **Scrollbars**: Hidden globally by one design-system rule — do not override `scrollbar-width`, `scrollbar-color`, or `::-webkit-scrollbar`.
  - **Overflow fade**: Mark horizontally scrollable bars with `data-overflow-fade`.
  - **Copy**: `window.molisCopy(btn, text, { done, failed })` switches only after real clipboard write without width jitter.
  - **Screen-reader announcements**: `window.molisAnnounce(text, { urgent })` (short outcome line; `urgent` only for failures; never keep private live regions).
  - **Collapsibles**: SDK `renderCollapsible({ summary, body })` (plain-text summary, sanitized HTML body).
  - **Tabular counters**: `<span class="mw-num" data-num-ghost="widest value">value</span>`.
  - **Scroll follow**: `window.molisFollow(container)` (`pin()`, `toLatest()`, `release()`, `restore(top)`, `resume()`, `lifetime.own(() => follow.dispose())`).
  - **Long lists**: `window.molisShowMore(list, { key, label, keep })` folds past 5 items while preserving `keep` items and open state across redraws.
- **In-place streaming code blocks**: `window.molisStreamText(container, html, { reveal, grow })` paired with `growCodeTokens` (`@molis-ai/molis-work-plugin-sdk/highlight`) recolors only from the changed line onward.
- **Sanitize & redact foreign text**: Render untrusted external text via `renderRichText` / `richPlainText` (`@molis-ai/molis-work-plugin-sdk/rich-text`, declaring peers `micromark`, `micromark-extension-gfm`, `sanitize-html`) and pass through `redactSecrets` before displaying or sending to a model.
- **Narrow & keyboard/touch accessibility**: Touch targets `≥ 44px`; hover-revealed row actions must also trigger on `:focus-within` and stay visible under `@media (hover: none)`; non-Tab controls declare `aria-keyshortcuts`.
- **Non-Interference & Studio Advanced Settings**: Craft rules guide development and Studio's configurable Builder prompt — never runtime install/save/render blockers.
- **Site-wide chat & quick-capture keyboard rule**: Every chat, discussion, or quick-capture input across the app and plugins uses **Enter to send / Shift+Enter for newline**, guarded against IME composition (`event.isComposing || event.keyCode === 229`) plus a **500ms post-`compositionend` tail guard** to block synthetic WebKit/Tauri macOS Enter commits.
- **Plugin-owned refresh & limits**: Declare `refresh` on participating views/aggregates, register `host.onRefresh(handler)` at mount, emit scoped `host.invalidate(target)`, page via cursors, stream via `BlobHandle`, and clip visual overflow in CSS ([elements.md](elements.md#manifest-scenarios)).
- **Recoverable truncation**: Place ellipsized/clamped names, paths, and summaries inside focusable/interactive controls so platform tooltips reveal full text without custom `title` attributes.

### Unsubmitted Text Survives a Reload

Every draft goes through `@molis-ai/molis-work-plugin-sdk/page-drafts`, built on `host.drafts`: one `new DraftStore(host.drafts, { changed })` per page, and for forms saved only on submit, `formDraft(store, key, root, { form, status })` keyed by form and object (`"note:" + id`, adding version for edit forms; ignores `type="search"`, passwords, read-only, checkboxes, and pickers).

- Create `formDraft` after populating initial values so baseline reflects loaded state; `restore()` fills only fields still at baseline and dispatches `input`. Call `clear()` on successful submit or cancel (capturing the instance before awaiting submit) and `stop()` when leaving without either.
- For multi-editor state under one key, use `store.read` / `write` / `edit`, and `update(key, change, { undoOnFailure })` for read-modify-write arrays. Concurrent views detect divergence via `compareAndSwap` (`state: "failed"` + retry button; `update` retries up to 3 times). Prompt on leave only while `store.unsaved`.
- Fields already persisted on every keystroke carry `data-draft-kept` (removing it if a save fails). Debounced auto-save inputs listen for `molis-work:draft-flush` on `document` via `saveOnDraftFlush(document, save, signal)` from `/page-drafts` and pass the save promise to `event.detail.waitUntil(...)` (the top page enforces a single 10-second deadline across language switches, account switches, and sign-out). Draft UI messages read `globalThis.t` (installed automatically in every plugin frame; in standalone tests outside Workbench, `Reflect.set(globalThis, "t", t)`).

## Slots: Where People Enter Your Plugin

`ui.views[].slot`:

| Slot | Placement | Examples |
| --- | --- | --- |
| `navigator` | Primary workspace switcher & pinnable Dock | Feed, Inbox, Pages, Goals, Coding |
| `stage` | Workspace tool surface (omitted from switcher) | Diff |
| `settings` | Global settings directory | Coding preferences |
| `island` | Persistent personal capture beside project switcher | Lingguang |
| `side` | Right sidebar tab beside Discussion, Browser, Files | Companion side tools |

Optional view metadata (`packages/contracts/src/platform/ui.ts`):

- `hue`: Tab-group color from `UI_VIEW_HUES` (`gray`, `brown`, `orange`, `yellow`, `green`, `mint`, `cyan`, `blue`, `indigo`, `purple`, `pink`, `red`, `steel`, `slate`); used exclusively on tab-group pills.
- Localized Manifest fields: `name_text`, `summary_text`, `title_text`, `composer_source.title_text`, `intake.title_text`, `intake.start.{title_text,hint_text}` (keep raw fallback text; legacy `name_en`/`title_en` are rejected).
- `group` (`navigator`/`island` only): `advance`, `make`, `personal`, `research`, or `code`; ordered by `island` first, then `order`, title, plugin name, view ID, UUID.
- Blank-create & home-start entries live on **actions**, not views (views declaring `creates` or `start` are rejected by `parsePluginManifest`): use `defineWorkflowContentActions` (`accepts: []`) for blank creation and `intake.start: { title, hint, title_text?, hint_text?, icon?, open? }` for empty-day home starts.

All plugins (built-in, Studio, installed) render identically inside lazy-loaded `srcdoc` iframes mounting only currently visible split panes. Workbench HTML contribution slots are `workbench.directory`, `workbench.main`, `workbench.overlay`, `workbench.settings`, and `workbench.side`.

### Icons & Views

Opening a plugin selects its first `stage` view (or first `navigator` view); tab icons choose from SDK `PLUGIN_ICON_NAMES` (falling back to `package`; `plugin pack` flags unknown names as non-blocking advisories). Set `keep_alive: true` as a hint to retain hidden panes while frame budget permits; always persist state needed on reopen. Directory projections preserve full names/summaries and delegate overflow to CSS.

<a id="sidebar-tabs-side"></a>
### Sidebar Tabs (`side`)

- Declare `{ view_id, slot: "side", title, contribution_id, icon }` targeting `workbench.side` (`declarative-html`). For document-tracking sidebars, add `context_binding: "focused-object"`, send `molis:side-ready` at boot, receive `molis:side-context` + monotonic `context_epoch` via `host.messages`, and echo that epoch on writes.
- Host mounts side views at `/projects/<id>/side/<plugin_uuid>/<view_id>` with the workbench stylesheet and `clientFactory` (`side: true`). Request tab activation via `molis:side-open { tab: "plugin", view: "<plugin_uuid>/<view_id>" }`.
- To list files in the sidebar Files tab, declare a file source instead ([files.md](files.md)).
- For side-panel browser automation on specific sites, declare `{ permission: "surface:browser", reason, origins: ["https://shop.example.com"] }` (exact origins only; no paths/queries/fragments). Automation grants per site origin default to permanent in `UnifiedPermissionService` until `once` or manual revocation (`C-09`); direct human browsing and downloads in the sidebar browser are action-as-grant and never blocked.
- **Remembered irreversible UI approvals (sidebar browser & desktop automation)**: When a person approves an irreversible UI action on a site or desktop app with **"Remember"** checked, that grant persists permanently per site/app in `UnifiedPermissionService` (never downgraded to `once` or re-asked every time); leaving "Remember" unchecked asks each time. File uploads are covered **only** by an explicit upload approval.

### Settings & Stage Data Declarations

- Plugins expose declarative settings via `settings_entries` (`settings.read` / `settings.write`, rendered dynamically at `/api/settings/plugin-entries/write`) or a custom `settings-page` on `workbench.settings` with optional `settings_data: { action }`, `settings_address: { query, hash }` (max 8 each; cannot declare `project`/`settings`/`settingsPath`/`embed`), and `settings_runtimes: true`.
- Stage pages read initial server data via `stage_data: { action }` (read-only user query on the opening view) delivered in `StagePageModel.data`; never piggyback foreign plugin data on `context`.
- Declare `ui.subject_context: [{ subject_kind, action }]` to share redacted, untrusted object text with the project page or work terminal (`{ <subject_kind>_id } -> { source_context } | null`).

## Stage Layout (Master-Detail)

Use `renderPluginStageShell({ surface, label, dataset, body })` from `@molis-ai/molis-work-plugin-sdk/ui` — never draw a second outer frame:

- Structure: `plugin-stage-shell` + `plugin-stage-list` (`mw-stage-list mw-stage-tree`) + `plugin-stage-workspace`, root tagged `data-<id>="workbench"`.
- Keep `label` localized via `t.text(...)`; never repeat the plugin title inside the stage.
- Rows use `mw-stage-entry directory-list-row` (`≥ 44px` height), never auto-selecting the first item; wide viewports collapse the list to `--surface-soft` on selection (`data-expanded="true"`), while narrow panes push full-width detail with `plugin-stage-back`.
- References: `inbox/src/ui.ts`, `pages/src/ui.ts`, `form/src/ui.ts` (Feed uses a dedicated reading layout).

## Browser Client

- Typed browser clients pick only needed fields from `UiPluginClientHost` (`@molis-ai/molis-work-contracts/platform/ui`), import ambient globals via `import type {} from "@molis-ai/molis-work-plugin-sdk"`, and call `host.pluginRoute(relativePath)` / `host.route(platformPath)`. Always use `scope.fetch` and `assertCurrent` for cancellation and stale-response isolation.
- **Installed / external & Studio plugins (`client.mjs`)**: The `srcdoc` frame loads `client.mjs` via dynamic `import(url)` expecting a default export `export default (host) => { ... }`. Because the `srcdoc` CSP sets `script-src <exact-client.mjs-url>` and `connect-src 'none'` with no import map, bundle your client code and any `@molis-ai/molis-work-plugin-sdk/*` helpers into a **single zero-import ESM file** (for example: `esbuild src/client.ts --bundle --format=esm --outfile=client.mjs`) with zero relative chunk imports or bare package specifiers remaining at runtime.
- **Built-in monorepo plugins (`CLIENT_FACTORY_SCRIPT`)**: Built-in packages (reference `plugins/native/form`) bundle `src/browser/*.ts` (`factory.ts`, `tsconfig.browser.json` with `noEmit` and DOM lib) via `esbuild --bundle --format=iife --minify --banner:js="(host) => {" --footer:js="}"` emitting `dist/<plugin>-client.js` (exported via `src/client.ts` and `workbench.clientFactory`).
- Unified composer `submit` returns `ComposerOutcome` (`{ state: "failed", message, feedback: "page" }` when the page renders its own recovery card; `"unknown"` for uncertain outcomes — never mask failure as `"sent"`).
- Record jumping: declare `record_kinds` on the view and handle `host.onOpenRecord` (highlighting hits via `markRecordText` from `@molis-ai/molis-work-plugin-sdk/open-record`), or `accepts_objects: true` for object-tab `molis-work:select-item`.
- Autosave never remounts active inputs or drops caret position; silent list refresh preserves scroll and selection without `location.reload()`.
- Heavy editors (e.g. ProseMirror) bundle as standalone browser IIFEs mounted in `apps/local-host/src/web-assets.ts`.

### Single-Continuation Actions (`needs_input`)

Non-Agent actions needing clarification return `{ status: "needs_input", interaction }` (`InteractionRequest` from `@molis-ai/molis-work-contracts/services/agent-interaction`). Remember asked questions, validate answers via SDK `questionAnswer` + `questionProblems`, and throw structured errors with `details.problems`. Host attaches `interaction.html` and field `details.errors` automatically; pages mount via `host.interaction(card, { onSubmit })` and `showErrors(details.errors)` (reference `plugins/native/form/src/drafting.ts`).

## Controls, Visuals & Client Lifecycle

- Import `renderButton`, `renderChoice`, `icon`, and `render*` from `@molis-ai/molis-work-plugin-sdk/ui` (never import private `@molis-ai/molis-work-design-system` from plugins); browser helpers from `/browser`; global types from `/page-globals`.
- Use only semantic tokens (`--font`, `--font-mono`, `--weight-title: 600`, `--weight-control: 500`, `--weight-body: 400`, `--page`, `--paper`, `--surface-soft`, `--rail`, `--line`, `--action`, `--accent`, `--dur-*`, `--ease-quint`, `--ease-spring`). Only use shared keyframes (`craft-rise`, `craft-fade-in`, `craft-drop`, `craft-rise-from-bar`; no custom `@keyframes`).
- Use `window.molisMediaZoom` for image pan/zoom and `molisCraft.{celebrate,land,ask,turn,carry}` solely for real state transitions.
- Mount once via `mountPluginClient(root)` and manage all listeners/timers/observers through `scope.{listen,timeout,frame,observe,own}`.
- Register `host.onRefresh(async ({ signal, target }) => ...)` via `createRefreshHandlers` (`@molis-ai/molis-work-plugin-sdk/refresh`), checking `signal` after every async read and keeping write receipts separate from display refreshes. When `target.subjects` is omitted (e.g. deletions or payloads exceeding the `[L5]` 16 KiB IPC event payload bound), reread the matching topic under current page grants.

<a id="object-presentation"></a>
## Object Presentation

Declare `presentation.objects` for objects your plugin owns (`kind`, `fields`, `forms: { chip, row, card, peek }`, optional `actions[].ref` as `capability_id` with `input_from`):

```json
{
  "presentation": { "objects": [{
    "kind": "note",
    "fields": [{ "key": "title", "role": "title" }, { "key": "updated_at", "role": "updated_at" }],
    "forms": { "chip": { "fields": ["title"] }, "row": { "fields": ["title", "updated_at"] } }
  }] }
}
```

- Pair each kind with a subject reader (`defineSubjectContextAction` + `bindActionHandler`) and a read-only values reader (`definePresentationValuesAction` + `bindPresentationValuesHandler`), authorizing every object per caller (`ok` with only authorized requested fields; `forbidden` / `deleted` with subject/revision/state only; `stale` with `read_at`; `unreadable` when no prior value exists).
- Render previews via `presentationFormFields` (`@molis-ai/molis-work-plugin-sdk/presentation`) + `renderPresentationForm` (`/ui`). Validate declarations with `validatePresentationDeclaration(manifest)` and `presentationValuesProblems(input, output)`, and inspect `/__ui/catalog#presentation-forms`.
- To embed foreign object chips/rows inside your own view, declare a slot (`accepts_forms: ["chip", "row"]`) and call `host.view.surfaceSlot(element, { slot_id, subjects })` passing `{ kind, id }` refs (no arbitrary platform business count cap; paginate or virtualize long lists in your view; Workbench renders outside your sandbox so foreign values never leak into your plugin; call `dispose()` on selection change).
- **Home preview pages**: Overview actions return ordered `items` + nullable `next_cursor` (`bindPresentationOverviewHandler` or storage cursor), supplying starts, outline, and opening sentences on page 1 while preserving full sentences, source references, and counts.

## Browser Acceptance

Whenever visible UI changes, walk the real flow in Chrome (`open plugin → select row → primary action → back`, plus empty state, error preservation, and narrow pane) — a static screenshot is not acceptance.
