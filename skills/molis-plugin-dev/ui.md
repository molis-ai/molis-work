# Plugin UI Views (`srcdoc` Frame Contract)

Read `skills/molis-design-ui/SKILL.md` for visual tokens, typography, alignment, and component craft.

## Frame & Interaction Rules

- **Shared `srcdoc` runtime**: Plugin UIs render inside lazy `srcdoc` iframes with `molis-work-plugin-base.css` (`mw-*` classes and semantic CSS variables) already provided. Import UI helpers from `@molis-ai/molis-work-plugin-sdk/ui` — never import `@molis-ai/molis-work-design-system` or `@molis-ai/molis-work-ui-host`.
- **Escape every interpolated string (`C-05`)**: Always wrap dynamic text, titles, notes, IDs, and error strings in `escapeHtml(...)` before inserting into HTML template strings.
- **Dialogs & toasts**: Never call `window.confirm`, `window.alert`, or `window.prompt` (enforced by `pnpm lint:ci`). Use `host.confirm({ title, body, confirmLabel, cancelLabel, tone: "danger" })` ONLY for truly irreversible deletes or external sends; use `host.showToast(message, tone)` + direct save/undo for reversible edits.
- **Drafts & focus preservation**: Connect non-trivial forms/editors to `formDraft` / `saveOnDraftFlush` (`@molis-ai/molis-work-plugin-sdk/page-drafts`) so 10-second `molis-work:draft-flush` preserves typed text across language switches and reloads. Restore focus/selection when re-rendering in place.
- **Full-stage vs. side-panel views**: Keep both full-stage (`slot: "navigator"`) and compact side-panel (`slot: "side"`) layouts functional and uncluttered; let narrow containers stack cleanly without horizontal overflow.
- **Distinguish 3 empty/failure states**: Always keep (1) project has no items yet, (2) active filters match zero items (with one-click Clear filters), and (3) read failed (with Retry, never claiming "empty") visually and semantically distinct.
