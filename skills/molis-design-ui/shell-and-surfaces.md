# Shell Structure, Standalone Surfaces & Desktop Native Constraints

Molis Work has one spatial shell. Plugins, modules, and settings pages contribute content into established host slots rather than inventing custom top bars, secondary global sidebars, or duplicate composers (the few full-page exceptions are enumerated in `specs/shell-page-exceptions/spec.md`).

---

## 1. Main Workbench Skeleton (Plan C Top Bar + Continuous Paper + Helm v13 Bottom Bar)

1. **Top bar (`44px`, Plan C "Tabs on Paper")**:
   - Single top-left breadcrumb pill `Project › Item` (defaults to `Project › Home`; displays an amber badge count inside the pill when decisions await you; no pinned permanent plugins, no `⌥1..9`).
   - Center tab strip: active tab joins the paper sheet below with a `2px --accent` top crown, followed by the `+` start-page button opening plugin/create launchers.
   - Far right keeps only two toggles: **Sidebar** and **Split pane**.
   - On desktop, reserve `var(--desktop-window-safe-inline-start, 88px)` on the left for macOS traffic lights, collapsing to `0` in fullscreen (**never hard-code `84px`**).
2. **Main workspace & right side panel**:
   - Binary-tree split-pane sheets; each `.tab-pane-body` / `.tab-workspace-exclusive` declares `container: plugin-stage / inline-size`. There is no per-page plugin pane cap (`#127`) and hidden tabs are not evicted by a frame-count ceiling (Decision 88 D17); only currently visible panes mount live plugin iframes.
   - Right side panel hosts platform views (Project Materials, Browser, Computer, Team Discussion, Docked Assistant, On-Demand Help, Shelf) plus plugin-declared Opt-In Manifest side views (**never hard-code plugin names or static whitelists in platform code**). Open/close state and width belong to the Host; plugins request focus via `molis:side-open`. **Background tasks live neither in the title bar nor as a right-sidebar tab** — open them from the composer's top-right strip or the "In progress" info bar.
   - Bottom-left itemized acceptance rail (`320px`) opens on demand; context toolbar `mw-ctx` and global search `⌘K` are the only floating tool launchers.
3. **Helm v13 bottom bar (three equal-height `74px` floating islands, uniform spacing)**:
   - **Left · Account bar**: Avatar (with sync status dot at bottom-right) + display name + three circular icon buttons (**Notifications**, **Plugins → Directory**, **Settings**). The notifications popover anchors directly above the bottom-left notifications button, never centered on screen.
   - **Center · Unified composer**: Centered at window-tier width, Enter to send. When collapsed, top-right shows `Done / Active / Up next` counters and expand toggle; expanding grows upward into a composer-width conversation sheet plus a right-side info panel above the decision deck.
   - **Right · "Your turn" deck**: Pending decision cards (primary CTA in solid ink-teal, secondary light button) with a footer counter for remaining items across other threads.
   - **Narrow & touch**: Under `(max-width: 600px), (pointer: coarse)`, all interactive targets are `≥ 44px` and inputs use `16px / 22px` to prevent iOS zoom; below `480px`, composer scene controls fold into "More".

---

## 2. Standalone Surface & Document Shell Completeness Checklist

Every standalone HTML document must satisfy all five requirements before shipping:

| Surface | Required Head & Styles | Required Client Scripts | Common Pitfalls |
| --- | --- | --- | --- |
| **Main workbench / Settings overlay** | `appearanceHead()` + synchronous `<head>` `THEME_BOOTSTRAP_SCRIPT` + full workbench/settings CSS (incl. `INTERACTION_OPTION_STYLES`) | Full shared script set | Never concatenate the same stylesheet twice in `page-assets.ts` |
| **Standalone settings `/settings/*`** | `appearanceHead()` + synchronous theme bootstrap + `KNOWLEDGE_PICKER_STYLES` | Same as overlay | Always read `--desktop-window-safe-inline-start` for traffic-light clearance (never hard-code `84px`) |
| **Plugin stage `plugin-frame` / `plugin-document-shell`** | `appearanceHead()` + synchronous theme bootstrap + base plugin styles (`molis-work-plugin-base.css`, `<80 KB`) | `MICRO_INTERACTION`, `CRAFT_FINISH`, `REFLOW`, `COPY_FEEDBACK`, `STATE_RING`, `SELECT_MENU`, `MEDIA_ZOOM`, `DROP_ZONE`, `OVERFLOW_FADE`, `FIELD_FIT`, `FLOATING_DETAILS`, `TIP`, `SCROLL_FOLLOW`, `SHOW_MORE`, `STREAM_TEXT` | Omitting `appearanceHead()` breaks skins and F1 typography inside the iframe |
| **Side views `side-view-document`** | `appearanceHead()` + synchronous theme bootstrap + `--r-sheet` paper radius | `SELECT_MENU`, `STATE_RING`, `CRAFT_FINISH`, `REFLOW`, `COPY_FEEDBACK`, `SCROLL_FOLLOW` | Missing scripts break `.mw-select` menus and state rings in side views |
| **Team discussion chat** | `appearanceHead()` + `renderSkinScope` + `renderShapeTokens` + `renderControlMetrics` + `CRAFT_FINISH_STYLES` + synchronous `THEME_BOOTSTRAP_SCRIPT` in `<head>` (never `defer`) | `MICRO_INTERACTION`, `CRAFT_FINISH`, `REFLOW`, `COPY_FEEDBACK`, `STATE_RING`, `SCROLL_FOLLOW`, `FIELD_FIT` | Calling only `renderShellTokens()` leaves `--r-tag` / `--control-h` / `--dur-*` undefined |
| **Arrival / Project picker / Update confirmation / Account entry** | All pages (including `renderPersonalAccountEntry` and the preserved desktop binary update confirmation screen) must include `appearanceHead()`. Desktop-specific CSS targets `html[data-native-desktop="true"]` only (stamped by the desktop shell; never branch on `?desktop=1` query params) | On-demand onboarding & micro-interactions | Targeting `body[data-native-desktop]` or `?desktop=1` lets macOS traffic lights overlap headers |
| **Catalog sub-iframes (`/bar`, `/navigation`, `/conditions`, `/assistant`)** | Must include `appearanceHead()` | Specimen scripts | Omitting `appearanceHead()` stops sub-frames from updating when skins/fonts switch |
| **Desktop placeholder & standalone exported HTML** (`webview-placeholder`, `fillpage`, `continuity`, Markdown/Document exports) | Semantic tokens aligned with current visual baseline (no legacy `#5e6ad2` purple) | Zero extra runtime dependencies | **`apps/desktop/webview-placeholder/` enforces static CSP with zero `'unsafe-inline'` — external `.css` only, never inline `<style>`** |

---

## 3. Arrival, Discussion Sidebar & Desktop Shell Continuity

- **Natural session expiry vs. active revocation (local-first promise)**: Distinguish natural token expiration from active revocation / device removal / sign-out using the locally recorded session expiry timestamp:
  - **Natural expiry**: Keep the user inside their current local space with all local features fully usable; display a calm topbar re-login notice (also reachable on narrow screens) and pause only cloud sync, online team features, and account management. **Never** blindly redirect `location.replace('/login')` on a 401 and kick the user out of local work.
  - **Active revocation / device removal**: Exit that space cleanly (without blocking on draft confirmation) while preserving all local data intact so signing back in restores work.
- Arrival and project-picker pages share identical light/dark semantic tokens and control heights so entering a project never jumps type scale, button height, or color temperature.
- Desktop "Open Settings / Model Settings" links always stay inside the in-app overlay or in-app route — **never kick the user out to an external system browser**.
- The legacy desktop menu-bar capsule (`capsule`) is retired; never reference or reintroduce it.
- The team discussion sidebar reuses the unified chat message, draft, follow, and copy components, forwards visibility and focus changes to the Host transport, preserves the author's draft when access is withdrawn, and clears shared history from view immediately.
