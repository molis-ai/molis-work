# Cross-Surface Flows, Plugin Layout Selection & Plain-Language Copy

Even polished individual screens feel disjointed if transitions drop drafts, split approvals, or leak internal jargon. All cross-module orchestration flows strictly through public platform contracts.

---

## 1. Eight Cross-Surface Standard Protocols (No Private Shortcuts)

| Scenario | Standard Protocol | Key Details & Guardrails |
| --- | --- | --- |
| **Missing model / connection round-trip** | `host.returns.go({ kind, ... }, { draft_key, step })` + `arrived()` + `renderResumePrompt` + `document` listener for `molis-work:model-ready` | Close modal `<dialog>` before navigating to settings; reopen only when `root.getClientRects().length && getComputedStyle(root).visibility === 'visible'`; desktop never opens the system browser |
| **Open a right side-panel view** | `molis:side-open { tab, view }` (same `postMessage` inside iframes); document-tracking views declare `context_binding: "focused-object"` with monotonic `context_epoch` | Respect collapsed state; switching documents must not hijack a user-selected tool |
| **Cross-module DOM events** | Register every `CustomEvent` in `packages/contracts/src/platform/dom-events.ts` in the same PR; dispatch `molis-work:open-settings-section` on `document` (not `window`) | No unregistered global events; organizing external sessions stays inside the workbench without losing split panes |
| **Surface objects on Home, search, references & peek** | Declare `manifest.presentation` (`row / card / peek / overview`) + search entries and object readers | Peek load failures show an inline error + retry inside the popover — never close silently. Home is a per-user declarative block layout (`surfaces.home-layout.*`) with platform blocks, one opt-in block per plugin (newly installed plugins append at the end and show by default; users can hide/reorder/switch row-or-card in Customize with instant effect + Undo + Reset to Default), and user text blocks. Plugins supply `overview` and objects only |
| **Feed the unified composer / mount selection tools** | Declare `composer_source` on actions; editors emit `molis:context-tools` on selection | Never build a second bottom composer or private selection popover |
| **Draft flush before leaving page** | `formDraft` (submit forms) & `saveOnDraftFlush(document, save, signal)` listening for `molis-work:draft-flush` (`event.detail.waitUntil(...)`) | On voluntary leave (language switch, account switch, voluntary sign-out), the top page enforces one **10-second** flush deadline; if still unsaved past 10s, confirm via `pageConfirm` ("Discard & leave / Stay"). **Never block forced logout** (revoked session / removed device) |
| **AI questions, action cards, approvals & grants** | Questions via `ask-user` + `agentQuestionHtml` (submittable inline); suggestions via `suggest-action` + `agent.offers.run`; all approvals and cross-time grants route through `UnifiedPermissionService` and the unified "Your turn" deck (primary "Allow (permanent)" surviving restart/upgrade/reinstall with zero TTL; secondary "Allow once"; per-item checkboxes for batch approvals; natural UI clicks grant directly) | **"Deny / Not allowed" is strictly single-shot** — rejects ONLY the current request and never writes a persistent deny rule (permanent revocation lives exclusively in **Settings › Permissions & Grants**, which offers revoke only, never "narrow"). Never filter approvals by translated strings; never bounce first-time grants to settings; denying one item never cancels checked siblings; never stack double confirmations onto natural UI clicks |
| **Image & document attachments** | Unlimited image count & combined bytes; client-side compression for single images `> 5 MiB`; extension fallback when OS MIME is empty | If compressed image or batch still hits a real physical/upstream limit, explain plainly whether count, total size, or single image hit it. Unsupported document types (e.g. `.xlsx`, `.pptx` where a target cannot read them) show plain-language save-as advice (spreadsheets → CSV/PDF; slides → PDF/plain text) — never raw `UNSUPPORTED_MIME` |
| **Convert / send objects elsewhere** | Public `horizontal/placement` actions + unified `host.showToast` | Never import another plugin's internals or query another plugin's SQLite file |
| **Live streams (SSE)** | Host SSE route + `molisWorkRequest(..., { as: "response", signal })` + `readEventStream` | Never raw `fetch` or headerless `new EventSource`; drop stream immediately on revocation or account switch (`C-09`) |

Use `host.onRefresh` to update visible views in place after `services.ui.invalidate(target)`, preserving active selections, unfinished edits, and pinned artifact references ([UI Platform](../../docs/platform/UI-PLATFORM.md#原生客户端生命周期)).

---

## 2. Plugin Stage Layout Selection & Unified Rendering

- **Master-detail list + detail plugins**: Reuse `renderPluginStageShell` (`@molis-ai/molis-work-plugin-sdk/ui`) with standard `--master-w` (`240px` / `280px` `--surface-soft`) and `@container plugin-stage` breakpoints. Never add new content to legacy global `workbench.directory`, never branch shell CSS on plugin IDs or `[data-*-delete]`, and use standard `aria-multiselectable="true"` for multi-select lists. Target unified container `.mw-stage-list-detail` (`[data-stage-list-detail]`) supports optional `ui.views[].stage_layout` (`detail_mode: "focus"` vs `"split"`), standalone item tabs hiding the list rail, `⌘/Ctrl+click` or middle-click `openBehind`, and `.mw-selection-bar`.
- **Document / reading / conversation plugins** (Pages, Lingguang, Jelly, Work Brief, Coding chat): Single centered column at `--measure-reading` (`680–720px`) or `--measure-form` (`760–880px`), folding TOC/inspectors via `@container`.
- **Canvas / board / wide-table / studio plugins** (Goals, Dataset, PPT, Shelf, Plugin Studio): Use `--measure-wide` (`1152px`) or canvas geometry while strictly keeping `mw-*` buttons, dialogs, empty states, status badges, toasts, busy states, and motion grammar.
- **No duplicate plugin title banner**: The workbench tab strip already displays the plugin name — show a top plugin header only in standalone or preview mode.
- **100% uniform plugin rendering**: Official built-in plugins, Studio-authored plugins, and externally installed plugins share the exact same lazy `srcdoc` iframe container (mounting only currently visible split panes, zero runtime signing, optional display-only official badge), `mw-*` primitives, stage shell, and tab-group contracts.

### Smooth Interaction & Workbench Freedom Principles

- **Focused concepts**: Keep Personal Space focused on 1–2 primary quick-capture entry points; clear 3-level proactive assistant toggle; optional target times on lightweight items; quiet default chat without noisy receipt banners; single-screen blueprint adoption.
- **Low-friction chat & send**: Smooth mid-run supplements with a dedicated one-click Stop button; inline questionnaire submission; independent Coding composer anchor; skip failed attachments with one click to continue sending; replies carry images and materials cleanly.
- **Clean in-place settings**: 6 clear global groups; top in-page switch between Global and Space overrides without 302 bounces; secondary tabs for rare items with zero empty tabs.
- **Keep critical onboarding, remove daily friction**: Preserve the first-run multi-step onboarding wizard and desktop binary full-screen update confirmation screen; instant in-place project creation; silent `⌘Q` quit when idle; lightweight menu-bar tray summary.
- **User agency & instant feedback**: Full support for `⌘+click` / middle-click multi-tab, unlimited split panes (lazy-mounting visible N panes), multi-window drag-out, zero artificial click cooldown blocking real users, never auto-folding a message the user just sent, `250ms` hover tooltips, one-click Inbox capture + Undo, instant custom skin application (no runtime headless Chrome audit), and native `⌘F` find-in-page.

---

## 3. UI Copy & Multilingual Discipline (Single Source of Truth)

Full wording formulas, zero-AI-jargon translation tables, and punctuation rules live in [`skills/molis-plugin-dev/text-and-appearance.md`](../molis-plugin-dev/text-and-appearance.md) and [`docs/system/GLOSSARY.md`](../../docs/system/GLOSSARY.md). Hold five baselines:

1. Route every UI string through `t("<owner>.<place>.<element>", args)` and dates/numbers through `format`. Store `TextRef` keys + args for persisted notices — **never branch or regex-match on translated strings**.
2. Button labels use **imperative verbs** (English Sentence case: `Import`, `Resume`, `Start` — never past participles `Imported`, `Resumed`). Irreversible deletes state a concrete verb ("Delete source"), never generic "Confirm" / "OK".
3. Write for people with zero AI background: never expose raw `Runtime`, `Agent`, `Prompt`, `Context`, `Receipt`, `Projection`, `Host`, or `Contract` in everyday copy; when a third-party term is unavoidable, write plain words first with the industry term in parentheses (e.g. `Key (API Key)`).
4. In Chinese UI copy, quote UI element names with corner brackets `「…」` and separate navigation paths with ` › ` (spaces on both sides); never put localized strings in CSS `content:`.
5. Run `node scripts/gates/translations.mjs --missing` and `node scripts/audit-ui-copy.mjs` after every locale change.
