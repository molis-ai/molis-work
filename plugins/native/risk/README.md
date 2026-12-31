# Risk

Publishing keeps the risk content and its progress. The linked items open only when they are also published to that project. Saving as a copy creates an independent open risk; it does not copy the original links, review tasks or action history.

The risk overview, the detail view and the side-panel record share one on-demand `client.mjs`. The entry picks the compact layout from `host.side`, and the link cards go to `host.view.surfaceSlot`. The overview rows are declared by `ui.record_row`. Cmd/Ctrl-click or middle-click opens one in a background tab. The page lays out by pane width (`@container plugin-stage`). The status ring spins while a risk is being mitigated. A review’s ring stays still until the review starts. The overview and the detail respond to a manual refresh, to risk writes in the current project and to the view becoming visible again. When the view becomes visible again it reads the review status from Schedule. The risk list and the link picker continue by `next_cursor`, and the filters carry through every page.

Review presets run at 09:00 local time. The custom picker rejects a local time skipped by a daylight saving change. When moving a review, its focus retains the original line breaks. If a status change is undone and Schedule could not resume the review, the page reports both outcomes.

It records a project's risks as its own object: the overview groups them by status, and the detail shows the description, impact × likelihood, the response, the linked objects and the progress. When a review is due, Schedule has the Assistant open an ordinary conversation about the risk; the risk page shows how it stands, its reply and the way to it. Other plugins cite a risk (a Goal's concern writes `cited_subjects`; Work Brief reads `risk.list` and the reader) and do not copy its content.

Package name: `@molis-ai/molis-work-plugin-risk`. It is an internal workspace package and one plugin in each project's Plugin Runtime (`createRiskPlugin()`, the factory declared by `registration` in `src/registration.ts`; the page entry is the `workbench` export of the same file). The Host does not wire it by hand. For requirements see [specs/archive/risk-plugin/spec.md](../../../specs/archive/risk-plugin/spec.md); for the design see [implementation.md](../../../specs/archive/risk-plugin/implementation.md).

## Where to read the code

The public entry point is [src/index.ts](src/index.ts).

| File | Purpose |
| --- | --- |
| [src/plugin.ts](src/plugin.ts) | `createRiskPlugin()`: the partition database `<partition>/libraries/<plugin_uuid>.db` (`services.database`) and the connection of the action catalog to the action handlers; sync comes from the partition declaration and `syncProjection` |
| [src/actions.ts](src/actions.ts) | Action contracts (input types inferred from schemas), handlers, scheduled reviews, search source, object reader (`risk.subject.read`), and presentation declaration |
| [src/store.ts](src/store.ts) | Partition database schema, error codes (`riskErrors`), and reads/writes across the four tables; each write commits in one transaction with its progress row |
| [src/manifest.ts](src/manifest.ts) | Plugin manifest, publication declaration, localized action text map, and the assistant method `risk-review` (text in [methods/](methods/)) |
| [src/model.ts](src/model.ts) | Plugin identity, shared constants, domain types, and `riskSeverity` (zero runtime imports, shared with the browser client) |
| [src/browser/views.ts](src/browser/views.ts) | Browser page types, shared UI helpers, and pure renderers for the overview, draft form, record, and review calendar |
| [src/browser/client.ts](src/browser/client.ts) | Browser page lifecycle, data loading, writes, link search, event binding, and `mountRisk` |

## Development requirements

- Owns: the risk records in a project, their linked objects and progress timeline, and the public sources that read them (list, reader, search, presentation).
- Does not own: the time and result of a review (a Schedule task; this plugin keeps no second copy); the content of linked objects (each owner's reader); model calls (this plugin does not call the AI).
- Public entry: `@molis-ai/molis-work-plugin-risk` (`src/index.ts`, exported through `dist`); contract `@molis-ai/molis-work-contracts/platform/plugin`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`. It does not import another plugin's implementation (section 1 of the [package boundaries rule](../../../docs/system/PACKAGE-BOUNDARIES.md)).
- Invariants:
  - It reads and writes only the five tables in its own partition database (`risk_items`, `risk_links`, `risk_events`, `risk_creations` for undo tokens, and `risk_editor_versions` for sync); other objects are read through their owner's reader, as the caller (`actions:delegate`).
  - A local write follows the last save and does not compare `revision` (multi-device conflicts go to the sync layer's conflict exit); changing a field or a link of a closed risk fails with `risk.closed`.
  - Every change declares its undo, which refuses when the same thing changed since: `risk.discard` and `risk.notes.discard` take a one-time `creation_token`, `risk.restore` puts back the fields an update replaced, `risk.links.add` and `risk.links.remove` undo each other, and `risk.review.revert` hands Schedule's `change_id` to `schedule.tasks.revert`. `risk.review.cancel` deletes the matching task that way; conversations it already opened stay with the Assistant. `risk.status.set` is a `local_write` with an undo: closing a risk only pauses its review, with the caller's permission, and reopening leaves it paused unless `resume_review` is true. When the caller may not list tasks, the review may stay on even though `review_left` is not returned. Check with `risk.review.get`; if Schedule is unavailable, say that it cannot be confirmed.
  - Progress stores only values, field names and the person's own words, not translated sentences.
  - Every failure is an `ActionError` whose code is `risk.<reason>` (`riskErrors`).
- Run after a change: `node scripts/run-tests.mjs tests/risk-plugin.test.ts tests/schedule.test.ts tests/schedule-host.test.ts tests/security-invariants-plugin-installations.test.ts` (the review is delegated to Schedule's one-off object task)
- Related handbooks: [skills/molis-plugin-dev/SKILL.md](../../../skills/molis-plugin-dev/SKILL.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

## Local development

```bash
pnpm --filter @molis-ai/molis-work-plugin-risk typecheck
pnpm --filter @molis-ai/molis-work-plugin-risk build
```
