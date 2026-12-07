# Component Board `/__ui/catalog` & `docs/design/` Prototypes

The sole living documentation for production UI primitives is **`/__ui/catalog`**; the sole shared prototyping harness is **`docs/design/kit/`**. Never build a second catalog or copy static CSS across prototypes.

---

## 1. Maintaining the Production Component Board (`/__ui/catalog`)

1. **Board first, then features**: Every new `mw-*` primitive, state variant, feedback primitive (e.g. `#platform-feedback`), or complex control must land full-state specimens (default / hover / focus / busy / disabled / error / empty) in `tooling/design-board/src/catalog*.ts` (or workbench chapter specimens via `hostSections: [{ chapter, html }]` in `apps/workbench/src/board/*-specimens.ts`). Never inject HTML via `.replace(...)` string surgery.
2. **Chapter structure & authoring rules**:
   - One chapter per page: `/__ui/catalog` renders the overview, `?chapter=<id>` opens a chapter, `?section=<id>` opens the chapter containing that specimen. Keep the 11 chapter names and ordering stable (protected by `tests/design-language.test.ts`), and keep `look-card` adjacent to `typeface` (`tests/appearance-parts.test.ts`).
   - No batch numbers or stale review badges in titles; every specimen string goes through `t()` with zero raw i18n keys or broken shortcut glyphs.
   - Icon-only buttons use `renderButton({ iconOnly: true, icon, label })` with required localized `label` via `t.text()`.
   - Sidebar navigation, chapter counts, and overview cards derive directly from rendered chapters (no hand-maintained counts); sidebar top includes `[data-catalog-find]` live filtering.
   - Section usage bars derive CSS class names from the specimen itself; "When to use / Avoid" guidance lives in `tooling/design-board/src/catalog-usage.ts` under keys `workbench.catalog-board.use.<section-id>-when` and `-avoid`.
   - Use full keys (`say("workbench.catalog-board.<group>.<key>")`) inside specimen files — do not wrap keys in a custom short-key helper named `t` that confuses the translation scanner.
   - **Dev-only boundary (`BLIND-27`)**: The design-system component board lives in the dev-only workspace package `tooling/design-board/` (`@molis-ai/molis-work-design-board`, `devDependencies` only), and `apps/workbench` compiles `src/board/` into `dist-board/`, both excluded from npm `files`, installers, and desktop payloads. The Host loads `@molis-ai/molis-work-design-board` and `@molis-ai/molis-work-app-workbench/board` lazily in developer mode only. Specimens import product helpers from `@molis-ai/molis-work-design-system` (or `/browser`) or `@molis-ai/molis-work-app-workbench/board-parts` (add missing exports to `apps/workbench/src/board-parts.ts`). Production code never imports any `board` entrypoint, and production styles/components never live in `tooling/design-board/` or `apps/workbench/src/board/`.
3. **Sub-frame appearance propagation**: Every sub-board iframe (`/bar`, `/navigation`, `/conditions`, `/assistant`) must mount `appearanceHead(appearance)` so switching skins, F1 fonts, light/dark mode, or density updates every child frame live.
4. **Targeted board verification**: Select affected tests with `node scripts/affected-tests.mjs` (`tests/*board*.test.ts`, `tests/primitives.test.ts`, `tests/design-language.test.ts`, `tests/appearance-parts.test.ts`, `tests/work-line-specimens.test.ts`) whenever changing board structure.

---

## 2. Prototyping & Archiving in `docs/design/`

- **Active directories**: Keep only `kit/` (sole prototype build tool & output), active full-screen baselines (`screen-polish/`, `folio-baseline/`), and unshipped explorations. Move shipped or superseded prototypes with `git mv` into `docs/design/archive/<name>/`.
- **Four prototype rules**:
  1. **Depend solely on `../kit/`**: Build via `pnpm build && node docs/design/kit/build.mjs` (emits `kit.css`, `kit.js`, `settings.css`, and `dist/{arrival,workbench,settings}.css`, `{theme,sprite,foundation}.js`). Never create a second `_catalog` or import sibling prototype CSS; keep local overrides inside the prototype directory using semantic tokens only.
  2. **Reference, not spec**: Include a concise `README.md` per prototype (batch, options, chosen direction) and link it from `docs/design/README.md`.
  3. **No new `.impeccable/` tracked files**: Put review screenshots in git-ignored `.impeccable/qa/review/`; do not commit new sidecar `design.json` groups.
  4. **Clean links on archive**: After `git mv` into `archive/`, update relative Markdown links in non-archive docs and verify zero stale hits with `git grep -n '<old-dir>' -- '*.md' ':!**/archive/**'`.
