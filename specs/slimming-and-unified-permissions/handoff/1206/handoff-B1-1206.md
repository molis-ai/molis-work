# B1 handoff (12-06): business limits and paid results (C3–C15), handed to B2

## Pushed

- **Branch `b/113-b1-business-limits`, head `88a1436dcb`** (from main `ea48f96147`). Not merged into `batch/113-final`; the core line merges it, as the coordinator asked. No PR.
- **Content: 13 platform-imposed business limits on plugins removed, "由拒变放" under decision 70.** The full table, the kept limits and the unsure list are in `b1-limits-pr-body-1206.md` in this folder; it can serve as the batch PR body.
  1–3. Plugin data export: 5000 rows per table, 500 files, 256 KiB per file and 2 MiB per export. All removed; the `truncated` field is gone too.
  4–7. Review documents: 500 files, 64 fields, 20,000 chars per field value, 8 MiB per document.
  8. `services.evidence` 5000 refs per call (`PLUGIN_EVIDENCE_BATCH` deleted). Feed now has its own `FEED_CONTENT_LEDGER_BATCH = 5_000`.
  9. Skill scenes silently cut to 200 scenes and 200-char names. The `scenes` schema `maxItems` removal is identical to #2641's, so it merges cleanly.
  10. `reviews.kinds` 16 (`PLUGIN_REVIEW_KIND_LIMIT` deleted).
  11. Connection-card slot `reason` cut to 80 chars (`UI_CONNECTION_NEED_REASON_MAX` deleted). The card body already scrolls.
  12. `services.connections.request` body limited to 256 KB.
  13. Connection-service declarations: `categories` 8, `project_hints` 16, `origins` 8.
- **Docs, all updated in the same commit:** plugin-dev `skills/molis-plugin-dev/SKILL.md` §155, `docs/platform/PLUGIN-DEVELOPMENT.md`, `docs/system/CONTRACT-CHANGES.md`, `horizontal/evidence/README.md`, and `specs/assistant-service-connections/spec.md`.
- **S- tests:** in `tests/partition-platform-services.test.ts` (S-98) only one comment changed; the assertion is untouched. The 5001 malformed refs are still refused, now for their format.
- **Not touched:** #2641, #2677, and L5's agent-host images.

## Not finished on this branch

- **Related tests: 44 of 89 ran, all passed.** The list is in `/private/tmp/claude-501/s/535767209296/scratchpad/limits-tests.txt` and the results in `limits-results.txt` (scratch, may be cleared).
- **Not run, 45 files:** everything from `tests/security-invariants-broken-package-uninstall.test.ts` alphabetically onward. That covers the other `security-invariants-*` files (connection-card / connection-services / plugin-connections / plugin-owner-files / review-kinds / sandbox-connections / skill-* …), plus `skill-*`, `system-skill-packs` and `todo-plugin`.
- **Browser e2e not run** (no local browser): `security-invariants-connection-card.e2e`, `connection-need-board.e2e`.
- `pnpm health:check` not run. `pnpm build` passed and `pnpm secrets:check` is clean.
- **Unsure items, for the coordinator to decide (not touched):**
  - Client sync 100 MB limit (`sync-content.ts`).
  - `VCS_READ_FILE_LIMIT` 1 MiB.
  - The 256 KiB / 1 MiB in NETWORK.md for Studio plugins' network, which goes through another path.
  - `WORKSPACE_FOLDER_ID_MAX` 200.

## Paid results discarded (113-6 ③, plugin group C3–C15): not started, no code

The inventory is `k-113-6-3-paid-results-inventory-1206.md`. So far I have only read the code for the first three. My notes:
- **C3 schedule:** `plugins/native/schedule/src/wakeup.ts` `assertCurrent`.
  - After the run, compare only exists, `enabled` and `archived` (plus `beforeEffect`). Drop the title, instructions, time, notify, repeat, run_at and subject comparisons.
  - Read `repeat` for the one-off stop from the current row, not from the snapshot taken before the run.
  - Test: next to "LOGIC-04" in `tests/schedule-conversation-tasks.test.ts`, add one where the title changes mid-run and the answer is saved.
  - `tests/feed-inbox-schedule-error-model.test.ts:309` lists the old "定时任务已暂停或改变" message; it should become "已暂停".
- **C4 pages:** `plugins/native/pages/src/ai-run.ts:26-27`. Delete the "concise rewrite is not shorter" refusal. The result is only offered and the person decides, so no flag is needed.
- **C12 todo:** `plugins/native/todo/src/organize-actions.ts:140-150`.
  - On a parse failure, do not ask again: call once.
  - Keep the raw reply on the batch and mark that part's materials as "not organized, raw kept". This needs a `TodoBatch` field and UI; design it first.
- **C5–C11 and C13–C15** (pages cap/lease, cognia shape/timeout, form, issues, todo truncation, ppt truncation, images 20 MiB): untouched; follow the "suggested fixes §3" in the inventory.
