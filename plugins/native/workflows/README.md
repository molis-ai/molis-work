# Workflows

A publish contains only the flow definition. Saving as a copy generates new station numbers, checks whether each station is usable against the target project's action catalog, carries no run history, and does not start the flow.

Workflows chains existing plugins into an ordered sequence with typed handoffs. Plugins keep working independently; a flow owns only ordering and how one step's output passes to the next.

- **Flow**: an ordered chain of stations (plugins or action steps) connected by handoffs.
- **Handoff**: template transform (`kind: "function"`, not a system judgment rule), AI (`kind: "ai"`), judgment (`kind: "judgment"`), or manual (`kind: "manual"`). Unconfigured handoffs show as not connected and cannot proceed.
- **Run**: an instance storing the chain snapshot at start, current step, and each handoff's content and result.

This package owns flow/run records, chain editing rules, handoff computation, the browser UI, Manifest routes, and the Plugin Runtime entry (`createWorkflowsPlugin`). The Host (`apps/local-host/src/partition-plugin-host.ts`) starts one instance per enabled partition with database `libraries/<plugin_uuid>.db` (no `project_id` column). Content stations are discovered from the action catalog via `defineWorkflowContentActions` (list, read, receive, optional blank-create); Feed, Inbox, Pages and Lingguang own those business implementations.

Flows store references to the chosen provider and action. At start and handoff, actions and permissions are re-checked by `provider_id` and `capability_id`. Unavailable references are kept with their reason and never silently swapped for another action. `revision` detects editing conflicts. Content stations declare `workflow_content` roles with explicit input/output schemas. Action steps come from the authorized catalog and receive mapped fields from the previous step; pre-check (`check`) rejects invalid or unreachable steps before recording any attempt. Content receivers retry with a fixed handoff key. Actions record an attempt before dispatch; unconfirmed outcomes require explicit retry to avoid duplicating external side effects. After cancel or revocation, no completion/failure is written and prior unconfirmed attempts stay for recovery.

- Contract: `@molis-ai/molis-work-contracts/platform/plugin`
- Migration: `goal-reorg-f2`

## AI handoff

`workflows.ai-handoff` is declared as an overridable `follow` prompt whose default lives solely in [prompts/workflows.ai-handoff.md](prompts/workflows.ai-handoff.md). All three locales share one override; the Host attaches reply language at call time.

The sample flow passes Feed content directly to Inbox, then uses AI (`preset: "one-page-brief"`, empty `instructions`) to organize a page for Pages. The editor displays the preset in the current UI language; call-time prompt decides actual output. Customizing instructions stores and renders the user's text as written; clearing pauses the handoff. Fixed versions and copies preserve this choice.

`src/model.ts` passes station identifiers and preset/instructions in `data` and previous title, body, sources and links in `materials`. The runtime fences materials separately and records declaration and instruction under one call id. Structured output uses `workflow_handoff`. Existing pending handoffs resume delivery directly (still gated by cancel/revocation before dispatch and save).

Verify end to end with local Chrome and temp Home: `node --import tsx --test --test-concurrency=1 tests/workflows-ai.e2e.test.ts tests/workflows-plugin.test.ts tests/workflows-whole-character.test.ts tests/workflows-handoff-idempotency.test.ts`.

## Touch entry for station operations

Station move/remove buttons render directly on no-hover or coarse-pointer devices without relying on synthesized mouse/focus events. Fine-pointer hover devices hide them when unhovered and unfocused, reveal them on keyboard focus, and hide them during drag. On coarse pointers, `.wf-tool` and `.wf-add` keep a 44px minimum touch target.

The touch regression drives native CDP `touchStart/move/end` (95px track, 120px/s, 60ms tap) and checks scroll, focus, and persisted order immediately at gesture end without added waits or retries.

## Development requirements

Project change observation decodes stable log keys covering deletions, frozen uploads, and kept conflicts; disabled uploads never report "no local change". `hasProjectChanges` does not read/export bodies or query other owners.

- Owns: project flows chaining existing plugins, and typed handoffs.
- Does not own: station content storage, model providers, or Feed/Inbox/Pages internals.
- Public entry: `@molis-ai/molis-work-plugin-workflows` (`src/index.ts` via `dist`, no deep imports into `src/`; `createWorkflowsPlugin` is the Runtime entry).
- Depends on: `@molis-ai/molis-work-contracts` and `@molis-ai/molis-work-plugin-sdk` (`defineErrorCodes` under `workflows.*`; status derived by `actionHttpStatus`). Do not import other plugins' implementations ([package boundary rules](../../../docs/system/PACKAGE-BOUNDARIES.md) section 1).
- Delegation & permissions: stations, action steps, and judgments come through `context.services.actions.directory` (`actions:delegate`), preserving caller `allowed_actions` and `validate_authority` under audience `workflow`. The plugin holds `storage:private`, `workflows:read`, `workflows:write`, `actions:delegate`, `feed:read` (decision 87 A2 / U-01), and `model:invoke`; step permissions belong to the caller. `destructive` and `external_send` actions are excluded from `steps.actions`, and saved flows refuse them before dispatch without leaving an attempt (`S-irreversible-callers`). Unannotated external MCP tools from Coding count as destructive and are excluded too.
- Action undo: uses only the action's declared `undo`, recorded on the step only when catalog `find` resolves the undo command. `workflows.runs.undo-step` re-runs `find`/`check`, writes `undo_sent_at`, calls the owner's undo command, and after `beforeEffect()` replaces it with `undone_at`. Any post-send error preserves `undo_sent_at` and records `undo_error` as an `OwnedTextRef` (shared `common.*` key/args, else `common.error.<kind>`, else `workflows.result.undo-owner-unknown`; foreign plugin keys are never stored). Concurrent undos coalesce; unconfirmed `undo_sent_at` blocks ordinary retries (`workflows.error.undo-unconfirmed`) until explicit `retry`. Undo marks do not advance the run token (`saveInstance` carries them across concurrent progress writes). Later steps are unaffected.
- Invariants:
  - Canceled/revoked calls write no business record (`await beforeEffect()` before writes; nested calls propagate `signal`, `beforeEffect`, and final authority checks). Unreachable steps never run or record an attempt.
  - A flow owns only order and handoff; unconfigured links cannot proceed.
  - Runs preserve chain snapshot, progress, and handoff records. Judgment stops persist reason and verdict on the held step without extra writes (C-09). Only human `workflows.instances.retry` (`POST /workflows/instances/:id/retry`) resumes a judgment-held step under fresh authorization; manual stops and unconfirmed post-dispatch steps get no retry.
  - Every run write strictly advances `updated_at`; stale continue tokens are rejected.
  - Edit saves bind to their original flow and snapshot; queued writes never rewrite a switched flow. Debounced edits flush to their original flow on exit.
  - Title and chain edits merge by submitted fields; conflicting window edits can be withdrawn back to prior fields.
  - Editor save status uses `window.molisAutosave`'s five states. Toasts go through `host.showToast` (undo uses its `undo` action). Completing a run via user handoff triggers `molisCraft.celebrate` on the run status.
  - Failed saves retain the latest draft and pause later queued writes until retry; failed drafts cannot start runs against the stale chain, and other flows stay usable.
  - Preview, continue, and failure read-back update only the originating navigation and run; late receipts never clobber later views or cancel in-flight submissions.
  - Prepared handoffs render read-only from `pending.output`; manual drafts survive failed read-back and lock during submit. Unknown action outcomes require explicit retry. Judgment stops never show handoff success.
  - Late AI answers are preserved (decision 70): applied if still waiting, else recorded in `kept_handoffs` (without advancing the run) for display below the handoff record. Canceled, revoked, or ended runs write nothing (C-09).
  - Prepared handoffs no longer require the generating model or judgment rule, though station availability and target authorization are still checked. See `tests/workflows-handoff-idempotency.test.ts` and `tests/workflows-handoff-ownership.e2e.test.ts`.
  - Search and tab opens locate flows by ID; directory loads first, latest open intent wins, missing ID returns directory. List rows use `ui.record_row` (`button[data-wf-open]`, title from `data-frame-asset-title`) for background tabs on Cmd/Ctrl-click or middle click.
  - Unavailable saved providers/actions are retained with their reason and never auto-replaced.
  - Only pre-dispatch catalog refusals prove non-execution; post-dispatch errors are treated as possibly executed.
  - Every handoff (succeeded, judgment-held, or failed after dispatch) is reported under this plugin's installation fact (`738c293f-f4f6-4752-9526-2580d65c2ae4.step`, `src/continuation.ts`, declared in `manifest.ts` under `observation.coverage`; `src/plugin.ts` invokes `observationActions.report` directly and swallows report errors after the business write). The fact carries `<run>:<step>` as an owner reference without copying handoff bodies. `artifacts.consumes` is `[]` (no `capabilities.consumes`).
  - Project deletion removes `<partition>/libraries/<plugin_uuid>.db` (label/order from `databases.partition.deletion` in `src/store.ts`), deleting flows (including hidden) and runs without invoking plugin code (PG-024).
  - Opening a station item checks saved provider against the current catalog (UUID for plugin pages, registered name for platform pages; never localized display name). Mismatch, revocation, or unavailability keeps the reference and blocks embedding.
- Refresh: listens to `host.onRefresh` (`src/browser/flow.ts`), no polling or full reload. Create/update/delete declare `invalidates: ["self", "search"]`; run commands use `["self"]` with `result_subject` pointing to `instance.workflow_id`. Post-write failures manually call `services.ui.invalidate` after the same authorization check (C-09). Pending edits, handoffs, drafts, dialogs, popovers, or drags defer re-reads until idle. Re-reads never regress to older run state.
- Paging: `workflows.list`, `workflows.instances.list` (includes `total`), `workflows.stations.items`, `workflows.steps.actions`, and `workflows.judgments.list` paginate by `cursor` / `page_size` (default 50). Lists show "Show more" (`workflows.page.load-more`); pickers follow cursors to collect all candidates.
- UI bundle: `dist/client.mjs` is built from `src/browser/factory.ts` (type-checked by `tsconfig.browser.json`). State, DOM, chain, request, and workbench helpers live in `page.ts`, operated by `flow.ts` (list, navigation, refresh, save, editor), `run.ts` (run stage and handoff rendering), `handoff.ts` (handoff actions), `link.ts` (link editor and popover placement), `step.ts`, `pop-events.ts` (popover events and model-settings return), `root-events.ts` (clicks, drags, dialogs, keyboard), and `client.ts`. Requests use `molisWorkRequest` (`page.ts`, paths relative to `/workflows` via `host.pluginRoute`).
- Text: UI strings use `workflows.*` in [locales/zh.json](locales/zh.json), [locales/en.json](locales/en.json), and [locales/ja.json](locales/ja.json). Action English `description` serves models; UI uses `title_text` and `description_text`. After changes, run `tests/plugin-client-bundles.test.ts`.
- Run after a change: `node scripts/run-tests.mjs tests/workflows-plugin.test.ts tests/workflows-action-steps.test.ts tests/workflows-handoff-idempotency.test.ts tests/workflows-step-directory.test.ts tests/workflow-content-actions.test.ts tests/workflow-station-kinds.test.ts tests/plugin-client-bundles.test.ts tests/workflows-judgment-link.test.ts tests/workflows-stop-and-token.test.ts tests/workflows-stop-effects.test.ts tests/workflows-delegation.test.ts tests/workflows-project-deletion.test.ts tests/workflows-store.test.ts tests/project-deletion-owners.test.ts tests/document-plugins-error-model.test.ts tests/builtin-plugin-assembly-gate.test.ts tests/observation-workflow-steps.test.ts tests/security-invariants-plugin-installations.test.ts`
- Handoff E2E (local Chrome): `node scripts/run-tests.mjs tests/workflows-handoff-ownership.e2e.test.ts`
- Related handbooks: [skills/molis-plugin-dev/host.md](../../../skills/molis-plugin-dev/host.md), [specs/action-architecture/spec.md](../../../specs/action-architecture/spec.md), [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

The starting-item picker reads every page exposed by the selected content station under the same action caller.
