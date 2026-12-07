# Tokens, Built-In Skins & Sans + CJK Typography

The single source of truth for visual values lives in `packages/design-system/resources/` (`skins/*.json`, `fonts/*.json`, `registry.json`). Feature and shell code consume semantic CSS variables only — never raw colors, font sizes, or font stacks.

---

## 1. Four-Surface Elevation Model

| Surface | Semantic tokens | Role | Rule |
| --- | --- | --- | --- |
| **Desk** | `--page` / `--nav-bg` | Window backdrop, top bar, bottom bar backing | Distinct step below paper without stealing focus |
| **Paper** | `--paper` / `--canvas` | Main stage, settings cards, active tab extension | Primary visual center; crisp pure white in light mode, elevated ≥ 7 lightness steps above desk in dark mode |
| **Soft** | `--surface-soft` | Master left column, settings rail, code blocks, inset info blocks (`.mw-facts` / `.mw-help-tip`) | **Note**: `--surface` equals `--paper` in the default skin — always use `--surface-soft` when a subtle tinted plane is needed |
| **Popover** | `--popover` + `--lift-2` / `--lift-3` | Menus, popovers, dialogs, toasts, decision deck | Lift via subtle highlight ring + multi-layer soft shadow; **never add heavy borders** |

---

## 2. Four Built-In Official Skins (Default A, Shared Semantic Tokens)

All four skins switch live in **Settings › Appearance & Language**, and all **256 combinations** (4 skins × 2 modes × 8 ink tones × 4 surfaces) pass **WCAG AA ≥ 4.5:1**:

| Skin ID | Name | Character | Core palette (Light / Dark) |
| --- | --- | --- | --- |
| `soft-workbench@1` (**default**) | **A · Soft Workbench** | Translucent misty-blue light desk + calm porcelain-teal dark desk | Light desk `#f5f7fa`, paper `#ffffff`, soft `#f8fafc`, ink-teal action `#1f3c56`, misty-blue accent `#316896`; Dark desk `#0f1318`, paper `#192029`, `--muted: #95a5b5`, `--faint: #8797a6`, action `#e4edf6` (`--action-ink: #101924`), `--on-accent: #0d1620` |
| `pure-studio@1` | **B · Pure Studio** | High-clarity Linear / macOS utility | Light desk `#f7f7f8`, paper `#ffffff`, obsidian action `#191a1e`, cobalt accent `#3358d4`; Dark desk `#0f1012`, paper `#1a1b20` + `1px` glass `--edge-highlight` |
| `warm-atelier@1` | **C · Warm Atelier** | Craft / Claude reading workbench | Light warm paper desk `#f8f6f2`, paper `#ffffff`, pine-ink action `#20453f`, teal accent `#286678`; Dark warm charcoal `#141210`, paper `#201d19` |
| `folio@1` | **Folio** | Low-saturation editorial print | Light apricot desk `#f4ede2`, paper `#fffdf8`, forest action `#245b45`, lake accent `#196967`; Dark pine-smoke `#171f1b`, paper `#202a24` |

### Color Semantics, Dark Highlight & Measure Tokens

- **Top `1px` glass highlight (`--edge-highlight`)**: Dark cards, paper sheets, settings groups, and popovers use `inset 0 1px 0 var(--edge-highlight)` for crisp edge definition instead of heavy black shadows.
- **Dark `--on-accent` contrast ≥ 4.5:1**: Never reuse `#ffffff` on bright light-blue/light-green dark-mode fills.
- **Seven standard layout measure & alignment tokens (`foundation.ts`)**: `--measure-reading: 700px`, `--measure-form: 760px`, `--measure-stage: 960px`, `--measure-wide: 1152px`, `--master-w: 240px`, `--master-w-wide: 280px`, `--text-start: 44px`.
- **Strict semantic hue assignments**:
  - `--action` / `--action-ink`: The single primary CTA button (at most 1 per visual plane).
  - `--accent` / `--accent-soft`: Focus rings, links, active progress, search matches.
  - `--amber` / `--amber-soft`: **Sole warm signal — strictly reserved for "your turn"** (approvals, pending questions, decisions, conflicts).
  - `--green` / `--green-soft`: Just completed / just passed (idle ready stays neutral).
  - `--red` / `--red-soft`: Errors / irreversible destructive actions.
  - `--hue-cyan` / `--hue-cyan-soft`: Waiting on external reply / paused.
  - `--hue-*` (14 hues): Tab-group plugin badges and mild object accents only; plugins do not own brand colors.

---

## 3. Radius & Shadow Ladder (Monotonic Only)

- **Strictly monotonic border-radius scale** (`resources/skins/*.json` aliases must match primary tokens; never invert `radius-control` vs `r-control`):
  - `--r-tag: 6px` (status chips, count badges — **no `999px` stadium pills**)
  - `--r-control` / `--radius-control: 8px` (buttons, inputs, segmented control items)
  - `--r-row` / `--radius-item: 10px` (list rows, nav items, inner soft blocks)
  - `--r-card: 12px` (settings cards, standalone cards, menu popovers)
  - `--r-sheet: 14px` (continuous work sheets, dialog interiors)
  - `--r-composer: 15px` (composer island and floating input bars)
  - `--r-dialog: 16px` (dialogs and edge drawers)
- **Shadows belong only to lifted elements**: Regular content panels have no shadow. Menus/popovers use `--lift-2`; dialogs/decks/toasts use `--lift-3`. Hover and active states communicate via tone shift and gentle press — **never cheap `:hover { transform: translateY(-2px) }` card float**.

---

## 4. F1 Sans + Three-Weight CJK Typography

The default font scheme is **F1 (`Inter Variable` + `Noto Sans SC` real `400 / 500 / 600` subsets)** to eliminate CJK negative tracking cramping and non-macOS weight collapse:

- **Font stacks**:
  - **UI Sans**: `"Inter Variable", Inter, "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif` (`Inter Variable` handles Latin + numerals; bundled `Noto Sans SC` covers full `400` + 100% UI vocabulary in `500 / 600`; `font-synthesis-weight: none` prevents faux bold).
  - **Monospace**: `--font-mono` (`SF Mono`, `JetBrains Mono`, `Cascadia Code`, `ui-monospace`, monospace). Global `:where(code, kbd, samp, pre)` sets only `font-family: var(--font-mono); letter-spacing: 0`; code blocks, terminals, and diffs consume `--type-code-*` directly without distorting inline `<code>` line height.
- **Locale-specific tracking & `:lang(ja)` zero-byte Japanese stack**:
  - Default / Chinese & mixed text: body `letter-spacing: 0`, headings `-0.012em` to `-0.014em` (**never apply `-0.011em` or `-0.03em` to Chinese**).
  - English (`:lang(en)`): body `-0.011em`, display headings `-0.024em`.
  - Japanese (`:lang(ja)`): All **4 built-in font schemes** (`system-sans`, `folio-rounded`, `relaxed-reading`, `system-menlo`) place native Japanese system fonts (`Hiragino Sans` on macOS, `Yu Gothic UI` / `Meiryo` on Windows, `Noto Sans JP`) ahead of bundled `Noto Sans SC` (+0 `.woff2` bytes), keeping body `letter-spacing: 0`.
  - **Language switcher**: The 3-language switcher (`简体中文 | English | 日本語`) stays single-line with zero wrap, clip, or horizontal overflow at `1440px`, `1024px`, and `390px`. Shared `mw-*` primitives never hard-code default Chinese labels.
  - Enable `text-autospace: normal` site-wide (automatic micro-spacing between CJK and Latin/digits without manual spaces in copy) and `font-feature-settings: "cv02", "cv03", "cv04", "cv11"`.
- **Eight fixed type steps** (enforced by `DESIGN.md` and `tests/soft-workbench-refinement.test.ts`: **`11 / 12 / 13 / 15 / 17 / 20 / 24 / 30px`** — never invent `14px`, `18px`, or weight `560`):
  1. `30px / 600 / lh 1.25`: Arrival / project hero title
  2. `24px / 600 / lh 1.30`: Settings page / standalone document title
  3. `20px / 600 / lh 1.35`: Stage content primary heading
  4. `17px / 400 / lh 1.8–2.0`: Long-form reading body (notes / Shelf pages)
  5. `15px / 600 / lh 1.45`: Settings section title / card group header / dialog prompt
  6. `13px`: `500` for control labels, buttons, row titles, active nav; `400 / lh 1.58` for body prose and input values
  7. `12px / 400 / lh 1.58` (`500` for compact view toggles): Descriptions, metadata, secondary text (`--muted`)
  8. `11px / 500 / lh 1.35`: Micro group eyebrows, shortcut badges, compact counts
- **Tabular figures**: All timestamps, counts, percentages, currency, line numbers, and progress ratios use `.mw-num` or `font-variant-numeric: tabular-nums`; live-changing counters add `data-num-ghost` to prevent horizontal jitter.
