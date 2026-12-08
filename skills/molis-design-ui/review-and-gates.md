# Five-Law Visual Self-Review, Live Inspection & Regression Commands

Never leave visual defects for the user to catch. Every UI PR must pass both **human-eyes visual self-review** and **lightweight automated checks** before handoff.

> **Shift-Left & Lightweight Verification**: Color restraint, contrast, and component order are **dev- and build-time craft standards** — never runtime blockers on saving drafts or applying custom skins, and never headless Chrome theme judges at runtime (custom skins give pure-math non-blocking readability hints + one-click reset). Style hygiene, undefined CSS tokens, and `window.confirm`/`alert`/`prompt` bans run as millisecond static CSS/AST checks; Chrome E2Es focus on core user journeys with shared Chrome reuse and zero fixed sleeps `≥ 500ms`.

---

## 1. Visual Order Five Laws (Check Every Change)

1. **One primary action per plane**: Excluding modal dialogs, at most 1 `mw-btn--primary` per visual plane; destructive actions use `mw-btn--danger`; secondary actions use crisp-bordered `mw-btn--secondary`.
2. **Clear elevation & boundaries**: Distinct desk (`--page`), continuous paper (`--paper`), soft surface (`--surface-soft`), and lifted popover (`--popover` + shadow); no white card nested inside paper, no nested cards, and no borderless gray inputs/buttons.
3. **Restrained semantic color**: Amber belongs strictly to "your turn"; healthy idle states stay quiet neutral; status chips stay `6px` (no `999px` pills); idle states never spin.
4. **Clean zh / en / ja rendering with zero leakage**: Chinese stays uncramped (`letter-spacing: 0`, `text-autospace: normal`, real `400/500/600` weights, `lh 1.58`); Japanese resolves native Japanese fonts via `:lang(ja)` with zero Simplified Chinese glyph mixing; the 3-language switcher (`简体中文 / English / 日本語`) stays single-line across `1440 / 1024 / 390`; tabular numerals stay aligned; zero raw i18n keys, hard-coded default copy, binary `zh`/`en` branches, or wrong-language error leakage.
5. **Keyboard, touch & split-pane completeness**: Hover actions have `:focus-within` and `@media (hover: none)` equivalents; touch/narrow targets are `≥ 44px`; `600px` split panes have zero horizontal overflow, `≥ 280px` content column width, and zero double scrollbars.

*Memory history note*: Display who performed each change; when a change was undone, show both the original author and the undoing actor from the receipt in the current locale, including the plugin UUID where present.

---

## 2. Automated Check Commands (T0 / T1 Cadence)

Requires locked **Node 24.15.x** and **pnpm 11.9.0**. Use **T0** while coding (single-package `pnpm --filter <pkg> run build` + targeted `node --test`, bypassing the global slot) and run **T1** once before PR handoff (`pnpm build` + affected tests + guardrails). **Never run `full-suite` locally or tag routine UI PRs with `full-suite`** (T2 runs in CI for nightly `main`, stage gates, and engine swaps — ratified at 14 CI shards + 62 core E2E; see `docs/system/PARALLEL-DEVELOPMENT.md`).

### A. Guardrails, Design System & Style Regression (Required)
```bash
pnpm health:check
pnpm boundary:check
pnpm secrets:check
node scripts/run-tests.mjs \
  tests/soft-workbench-refinement.test.ts \
  tests/ui-baseline.test.ts \
  tests/ui-resources.test.ts \
  tests/ui-baseline-release.test.ts \
  tests/coss-control-language.test.ts \
  tests/scrollbars-hidden.test.ts \
  --jobs 1
```

### B. Copy, Asset Budget (On Demand) & Visual Diff
```bash
# Locale completeness & plain-language copy audit
node scripts/gates/translations.mjs --missing
node scripts/audit-ui-copy.mjs --strict

# On-demand asset & first-screen size checks (non-blocking; note growth in PR)
pnpm page-assets:check
node scripts/gates/first-screen.mjs --base origin/main

# Visual comparison when shared styles, shell, or skins change
pnpm visual:compare
```

### C. Interaction, Component Board & Studio Smoke Tests (As Affected)
```bash
node scripts/affected-tests.mjs

node scripts/run-tests.mjs \
  tests/touch-targets.e2e.test.ts \
  tests/appearance-settings.e2e.test.ts \
  tests/dialog-submit-rules.e2e.test.ts \
  --jobs 1
```
*(Legacy `studio:replay` is retired; verify Plugin Studio changes with `tests/agent-studio.e2e.test.ts` and the Isolated Test Sandbox.)*

---

## 3. Five Mechanical Anti-Regression Layers

1. **Static CSS refinement sweep (`tests/soft-workbench-refinement.test.ts`)**: Scans all built-in plugin stylesheets, embedded style blocks, standalone exported HTML, and discussion styles for inverted radii, prohibited hover floats, off-scale curves/type sizes, scrollbar overrides, and viewport layout `@media` inside plugins.
2. **Zero undefined CSS variables**: Verifies every `var(--*)` reference across emitted CSS bundles resolves to a real token definition.
3. **Standalone shell completeness**: Checks that every HTML shell (Workbench, Settings, discussion, plugin frames, side views, catalog sub-iframes) loads `appearanceHead()` and required shared scripts.
4. **Zero native blocking dialogs**: Static checks forbid `window.confirm` / `alert` / `prompt` and hard-coded Chinese filter logic; `.mw-select` and date-enhancer adoption is enforced through dev standards and code review.
5. **Focused core-journey Chrome E2Es**: Reuse one Chrome instance per file (`sharedGoalChrome`), zero fixed sleeps `≥ 500ms`, deterministically asserting `600px` split-pane fit, `250ms` anti-flash, and failure rollback.

## 3.5 Governance Gates & Test Hygiene

- **3-Question Runtime Restriction Gate**: Every PR adding a runtime UI intercept, modal confirmation, read-only lock, or precondition must satisfy all three questions — reject otherwise: (1) Does it directly enforce `C-01..C-12` or prevent irreversible external loss? (2) Can it NOT shift left into dev standards, Skills, or Studio Advanced Settings? (3) Can it NOT be replaced by immediate execution + Undo or calm notice?
- **Zero Dead Code**: Removing a runtime restriction, dialog gate, or legacy style/component must delete all dead branches, CSS rules, config flags, error codes, orphan 3-locale keys, obsolete `S-*` docs, and stale tests in the same PR.
- **Test "Three Don'ts"**:
  1. **Don't** write regex source-scanning tests or tests locking arbitrary counts, translated strings, or private CSS/DOM structure.
  2. **Don't** boot full `local-host` + 20 built-in plugins inside a single-plugin unit test (use `createIsolatedPluginHarness` and migrate legacy tests when editing them).
  3. **Don't** create a separate one-off micro test file per bugfix — add assertions to the owning domain's existing test file.
- **Brittle-test PR justification & `F-TEST-03` ban**: Document every edited or deleted brittle test explicitly in the PR body. **Never weaken `C-01..C-12` or public contract assertions** (any security test changing from deny to allow requires explicit user approval — coordinators/subagents cannot approve on the user's behalf — plus an explicit deny-to-allow table). **Never use 2-argument string `assert.throws(fn, "msg")` or `assert.rejects(fn, "msg")`** (`F-TEST-03` — silently matches any error; always pass a `RegExp`, `Error` class, or predicate function).

---

## 4. Isolated Live Inspection Matrix (Never Touch `~/.molis-work`)

Launch against a disposable `MOLIS_WORK_HOME` and verify:
- **Themes**: 4 built-in skins (especially default `A · Soft Workbench`, plus `B`, `C`, `Folio`) × **light + dark**.
- **Locales**: **zh** (Sans + Noto Sans SC 3 weights & `text-autospace`) + **en** (Sentence case, natural wording, zero Chinese leaks) + **ja** (`:lang(ja)` native system fonts, polite `です・ます`, single-line 3-language bar across `1440 / 1024 / 390`, clean in-place `zh → en → ja → zh` reload).
- **Viewports**: `1440px` full width, `680px` split pane / open sidebar, `390px` narrow mobile.
- **States**: Empty, loading (`< 250ms` silent, `> 250ms` feedback), success, failure preserving draft, cancel, keyboard Tab & `Escape` focus return.
