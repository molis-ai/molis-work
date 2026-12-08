# Motion Grammar ("One Change, One Move") & Deterministic Feedback

Motion is not decoration, and feedback is not an afterthought. Every frame must answer "what just happened, who is working now, and who acts next", while remaining interruptible at any moment.

---

## 1. Motion Tokens, Refresh-Free Continuity & Six Core Primitives

### Standard Durations & Curves (No Magic Milliseconds or Custom JS `cubic-bezier`)
- **Duration tokens**: `--dur-press: 130ms`, `--dur-hover: 130ms`, `--dur-move: 250ms`, `--dur-arrive: 420ms`, `--dur-moment: 640ms`, `--dur-stagger: 60ms`, `--dur-reveal: 90ms`.
- **Curve tokens**:
  - `--ease-quint` (`cubic-bezier(.22, 1, .36, 1)`): Primary movement and expansion with a crisp stop.
  - `--ease-spring` (`cubic-bezier(.2, 1.35, .4, 1)`): Subtle bounce **only for compact controls ≤ 32×32px** (icon button press, checkmark settle, switch thumb); larger buttons, option cards, and segmented sliders use `--ease-quint`.
  - `--ease-reveal`: Streaming ink-reveal progression.
- **Four refresh-free continuity rules**:
  1. **Persistent DOM + FLIP**: Filter switches, view switches, and list mutations call `window.molisListTransition` / `window.molisReflow` (including smooth container height breathing) — never full `innerHTML` teardown flashes.
  2. **Smooth expansion**: Collapsible details use `<details class="mw-collapsible">::details-content` natural height transitions; `.mw-inset-row__drawer` uses compositor-only `craft-rise`.
  3. **Compositor properties only**: Animate `transform`, `opacity`, and (only at the streaming leading edge) subtle `filter`; travel distance `≤ 16px`; **exits run 30–40% faster than entrances**; collapse to zero/instant under `prefers-reduced-motion: reduce`, `[data-craft-still]`, and `navigator.webdriver`.
  4. **Restrained entry**: Use `.is-arriving` on entrance only. Stagger at most the first 4 items with `--dur-stagger` (item 1 at `0ms`, item 4 at `180ms`); item 5 onward appears immediately.

### Six Grammar Primitives

| Primitive / API | Meaning | Correct use | Avoid |
| --- | --- | --- | --- |
| **`molisCraft.carry`** | Same object changes position | Opening list row into detail, switching item into top-left pill, carrying title into dialog | Unrelated page jumps |
| **`molisCraft.turn`** | Forward / back / paginate | Switching settings pages, onboarding steps, calendar months, returning to default Home (`16px` directional slide) | In-place refresh on the same screen |
| **`molisCraft.land`** | New item enters list | Single gentle misty-blue wash fade on a newly arrived message, artifact, or installed plugin | Flashing every row on initial page load |
| **`molisCraft.ask`** | Now your turn to decide | One single amber ripple when an approval, question, or high-risk prompt arrives in the deck or sidebar | Infinite pulsing loops or routine notices |
| **`molisCraft.celebrate`** | Restrained milestone moment | Subtle brief accent on goal completion, workflow finish, or form publish | Initial loads or ordinary saves |
| **`molisReflow` + hover reveal** | List reorder / inline row actions | Smooth gap close on delete/sort; title yields cleanly on hover while actions slide in (always pair with `:focus-within` and `@media (hover: none)`) | Flashy redraws; hover-only actions unreachable by keyboard or touch |

---

## 2. Deterministic Feedback Loop (0ms → 250ms → Receipt / Rollback)

1. **Immediate press response (`0ms`) & site-wide Enter-to-send**: All `.mw-btn` controls give a crisp `scale(.985)` press returning without overshoot. **Every chat, discussion, and quick-capture input across Molis Work and plugins** uses **Enter to send / Shift+Enter for newline** (optimistic append `<16ms`, restoring draft + revision losslessly on failure), guarded by IME composition detection (`event.isComposing || event.keyCode === 229`) plus the **WebKit / Tauri macOS `500ms` post-`compositionend` tail guard** blocking trailing synthetic Enter / `beforeinput` newlines.
2. **Hover reveal (`100ms` intent delay, slow in / fast out)**: Message action bars enter with `transition-delay: 100ms` + `var(--dur-hover)` to ignore pass-through cursors and exit with `var(--dur-stagger)` (`60ms`) zero delay; `:focus-visible` shows immediately and `@media (hover: none)` stays visible. Rich capsule hover cards use `600ms` initial / `0ms` warm switch / `200ms` pointer bridge, upgrading on click to a pinned `role="dialog"` body portal.
3. **`250ms` silence threshold & `window.molisBusy(btn, work, opts?)`**:
   - Operations faster than `250ms` **never flash skeletons or spinners**. Past `250ms`, fade in `.mw-spinner`, set `data-loading` + `aria-busy="true"` + double-click lock, preserve button width, trap `Escape` inside dialogs, and release in `finally`.
   - **Never** manually leave `button.disabled = true` grayed dead, **never** freeze the page with `workspace.inert = true`, and **never** show `.mw-loading` before `250ms`.
4. **Single Host toast queue (`host.showToast` / `window.molisToast(message, options?)`)**:
   - One queue across the entire app, anchored `calc(var(--helm-h, 74px) + 14px)` above the bottom helm; each new toast clears the previous timer.
   - Three standard durations: `short: 2600ms` (pure confirmation, `role="status"`), `normal: 4200ms` (info/warning), `long: 7000ms` (error or toast with `undo`/`action` button — pauses countdown automatically on hover or keyboard focus, replacing blocking confirmation dialogs for frequent reversible actions).
5. **Unified five-state autosave & leave-time draft flush (`window.molisAutosave`, `molis-work:draft-flush`)**:
   - `idle` (quiet, takes no visual noise) → `dirty` (neutral "Unsaved") → `saving` (micro-ring past `250ms`) → `saved` (brief highlight, fades after `2.2s`) → `error` (persistent red + preserved draft + `retry()`).
   - Standard submit forms wire `formDraft`; debounced auto-save editors wire `saveOnDraftFlush(document, save, signal)` (listening for `molis-work:draft-flush` and registering the save promise with `event.detail.waitUntil(...)`). On voluntary leave (language switch, account switch, voluntary sign-out), the top shell waits up to **10 seconds**; if unsaved work remains past 10s, it opens an in-page confirmation letting the person choose **"Discard & leave"** or **"Stay"**. Forced sign-out (revoked session/removed device) never blocks on confirmation.
6. **Optimistic toggle rollback (`window.molisOptimisticToggle(control, work, opts?)`)**: Updates visually at once; on failure snaps back to prior state, restores interactivity, and reports via `molisToast`.
7. **Calm, actionable error & danger copy**:
   - Irreversible actions use `host.confirm({ title, body, confirmLabel, cancelLabel, tone: "danger" })` (Cancel left, red concrete verb right), naming action + target directly in the title and stating irreversible impact + preserved items in ≤ 2 calm sentences.
   - Errors, interruptions, and empty states follow **What happened → Reassurance / impact → Next step**, explicitly noting that existing work is preserved. Host HTTP/SSE/WS and Prologue exits translate to `common.error.*` in the active locale — never expose `MODEL_HTTP_ERROR`, `SYNC_*`, AJV paths, or wrong-language strings; reserve technical detail for copyable diagnostic IDs (`call_id`) and **Settings › Diagnostics**. Date/time inputs use `window.molisEnhanceDateInputs()` with localized `aria-label`s.

---

## 3. Four AI Collaboration States & Smooth Streaming Floor

| AI Moment | Required UI & behavior | Avoid |
| --- | --- | --- |
| **1. Working** | Fixed `20px` state ring (`.mw-state-ring--fixed`) switching `[data-mw-state]` in place (persistent DOM, continuous phase) beside a `flex: 1` phrase slot preventing duration jitter. `molisStreamText` v2 settles only the mutated node without cutting off prior `.mw-fresh` ink-reveal waves (`blur(2px)`, `90ms`, finalized cleanly at stream end). Code blocks grow in place; thinking collapses lightly (honoring `data-user-toggled` on manual click or `⌘F` `beforematch`). Nested steps isolate hover via `:not(:where([data-mw-step] *))`. `molisFollow` uses gentle damped bottom tracking and yields immediately on user scroll/touch | `500ms` choppy polling; cutting off in-flight fade animations; swapping `20px` ring for `13px` icon causing `7px` jump; hijacking upward scroll; `:has()` hover on large containers; looping text shimmer |
| **2. Needs your decision** | Unified into the bottom-right "Your turn" deck (linked to info bar and inline context); sole amber accent + one `molisCraft.ask`; states concrete impact and verb buttons | 4 different approval dialogs in 4 places; nested double confirmations |
| **3. Uncertain outcome** | Amber notice ("Outcome uncertain · Please verify") + jump to verification record (aligned with Prologue `reconcile-required / unknown`) | Pretending success or offering blind one-click replay of external side effects |
| **4. Failed / Blocked** | Clear red plain-language reason + **preserve draft, input, and attachments intact** + clear recovery action (`host.returns.go` for missing model, inline retry, copyable `call_id`) | Silently closing dialogs, dropping input, or exposing raw `401` / `MODEL_CONTEXT_OVERFLOW` codes |
