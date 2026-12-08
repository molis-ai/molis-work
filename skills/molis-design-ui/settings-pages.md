# Settings Pages Guide (Global 6 Groups + Space Configuration + Plugin Settings)

Settings converge on three scopes (`Device` / `Home` / `Project`) with an in-page top switch between "Global default / Current space override" and one route root `/settings/<id>` (no `/capabilities` duplicate root or 302 bounces). All permission management consolidates into the single **Permissions & Grants** page (no runtime signature or publisher-trust section).

- **Global settings (6 groups)**:
  - **This device**: Appearance & Language · Runtime & Updates · Diagnostics (incl. call records)
  - **Personal**: Sync · Memory · Work Records
  - **AI**: Models · Assistant · Characters · Kits (prompts, capabilities, judgment rules)
  - **Tools & Connections**: Service Connections (incl. web search) · External AI Tools ("Use them in Molis Work" & "Let them use Molis Work")
  - **Permissions**: Permissions & Grants (incl. local directories)
  - **Plugins**
- **Space / Project settings**: General · Folders (independent read-only vs read-write toggle per directory) · Project Guidance · Memory · Materials · Plugins · Kits · Characters · Permissions & Grants. **Personal Space (`personal`)** uniquely adds the **Cross-space access** switch + allowed-spaces checklist (stored in `UnifiedPermissionService`, replacing the legacy per-project × per-field `assistant.overview_grants` matrix; ordinary project spaces stay isolated by default).
- **Versionless Skills & Characters**: Skill and Character settings have **no version switcher, publish draft, history, or rollback controls** — they always show and save the single current version immediately, paired with a clear **"Who can edit"** permission control backed by `UnifiedPermissionService`.

Global and space settings render **100% identically** inside both the workbench overlay and standalone `/settings/*` routes.

---

## 1. Unified Skeleton

| Region | Standard | Anti-pattern |
| --- | --- | --- |
| **Left navigation rail** | Fixed `228px` across standalone and space settings, `--nav-bg` fill, `1px solid var(--line)` right border; global settings include a live **`[data-settings-nav-filter]`** search box (auto-hides empty groups, `Escape` clears, collapses cleanly below `760px`) | 50px oversized rows, `5px` ad-hoc radius, `inset 2px` left bars, unsearchable 20-page nav |
| **Nav items** | Standard `32px` height, `var(--r-control, 8px)` radius, `13px` text, `16px` icon slot + `10px` gap; active item uses `--accent-soft` + `500` weight + `--accent-strong` icon; group eyebrows `11px / 500 / --muted` | Divergent active styling between overlay and standalone routes |
| **Right content column** | Left-aligned vertical flow constrained to `max-width: 760px` (`--measure-form`); optional `mw-return-bar` at top; **`24px / 600` page title + at most one plain lead sentence (no heavy bottom border)**; dark cards carry `1px` `--edge-highlight`; inline disclosure aligns at `var(--text-start, 44px)`; numeric columns use `tabular-nums` | `30px` title with heavy divider; `960px` centered body jumping axes between pages |
| **Desktop safe inset** | Standalone settings pages check `html[data-native-desktop="true"]` only and read `var(--desktop-window-safe-inline-start, 88px)` (auto-collapsing to `0` in fullscreen) | Hard-coded `padding-left: 84px` or `?desktop=1` detection |

---

## 2. Sole Content Pattern: P5 Card-Row Family ("Section Title Outside, One Card Below, One Setting Per Row")

Every settings page (Host and plugin-contributed `workbench.settings`) uses the five P5 renderers from `@molis-ai/molis-work-plugin-sdk/ui`:

1. **`renderSettingsSection` (`.mw-settings-section`)**: `15px / 600` heading outside the card, followed by one `--paper` rounded card (`var(--r-card, 12px)` + `1px solid var(--line)` + subtle lift shadow) with `1px solid var(--line)` hairlines between rows.
2. **`renderSettingRow` (`.mw-setting-row`)**: `min-height: 58px`, left text (`13px / 500` label + `12px / --muted` one-line explanation), right control (standard `32px` `mw-switch`, `mw-select`, `mw-input`, `mw-btn`, or `mw-toggle-group`).
3. **`renderObjectRow` (`.mw-object-row`)**: Lists of models, connections, characters, rules, folders, or grants; quiet idle status, coloring only "needs you" or error states.
4. **`mw-setting-fold` (inline disclosure row)**: Multi-field editors or expandable lists open smoothly inline beneath the row instead of launching full-screen modals for two fields.
5. **`renderListToolbar` / `renderQuestionList`**: Search, filter, and a single create button without nesting a second white card.

### Never Override Shared Controls
- Never stretch settings inputs to `36px` or stack `--lift-1` shadows on them (keep `var(--control-h, 32px)`, compact `28px`).
- Never invent `input.settings-switch` or paint switch tracks with `var(--ink)` (use `.mw-switch`).
- Never use `window.confirm` or native `type="date|time"` in settings pages.
- Keep overlay and standalone CSS complete: workbench CSS includes `INTERACTION_OPTION_STYLES`, and standalone settings CSS includes `KNOWLEDGE_PICKER_STYLES`.

---

## 3. Navigation, Instant Save Feedback & Plugin Settings Wiring

- **Anti-flash page switch**: Left-rail switches show `.mw-loading` only after a `250ms` threshold (fast local reads never flicker; save buttons use `molisBusy`) paired with subtle `molisCraft.turn` directionality.
- **Instant save & rollback**: Toggles and selects use `molisOptimisticToggle`; failed saves revert immediately, restore interaction, and show an inline `role="alert"` error without swallowing state.
- **Return trips**: Entering settings from a missing-model/missing-connection surface shows `mw-return-bar`; saving emits `molis-work:model-ready` (or the registered `dom-events.ts` event) and returns the person with their draft preserved.
- **Plugin settings pages**: Register `slot: "settings"` + `workbench.settings`, reading own data via `settings_data`, route params via `settings_address`, and runtime lists via `settings_runtimes: true` (see [`skills/molis-plugin-dev/ui.md`](../molis-plugin-dev/ui.md)); keep plugin-specific business data and source accounts inside the plugin stage rather than global settings.
