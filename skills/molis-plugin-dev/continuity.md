# Continuity: Objects, Revisions & Assistant Handoffs

One piece of work moves fluidly across the bottom-bar Assistant, plugin views, and direct human edits. Every plugin must uphold two guarantees: **other surfaces can always read your object's latest truth, and stale edits never silently overwrite newer revisions.**

The platform maintains no duplicate global mirror of business bodies. Your plugin owns object content, revision, and deletion state; semantic owners (like Assistant) record work-to-object edges in Context Ledger; Agent Host owns runs, questions, and confirmations.

## What Your Plugin Provides

1. **Object context reader**: Expose one reader per displayed object kind:

   ```ts
   defineSubjectContextAction("<plugin>.subject.read", "<kind>", "<Name>", ["<plugin>:read"]);
   ```

   Omit `attached_to` when empty (do not pad with `[]`). Implement the handler with `subjectContextPage({ subject, revision, title, content, attached_to, open }, input, caller)`: returns full text by default, or Unicode code-point pages via `{ cursor?, page_size? }` until `next_cursor === null` (reauthorizing every page), plus a `revision` token that changes whenever content changes, `attached_to` (`ActionSubject[]`), and `open: { surface, id }` matching `host.openItem(surface, id)`. Throw `<plugin>.not_found` when deleted so Assistant shows "No longer exists" instead of "Temporarily unreadable". Only one provider may own a given kind.

2. **Mutating actions declare `result_subject`**: List one `subject_kinds` entry and declare `result_subject: { id: "document.id", revision: "document.version" }` pointing to fields in `output_schema`. Pages pass `read_version` so the server can run 3-way merge against the read baseline (AI and external tool callers are not forced to supply a version); never reject ordinary local single-user saves with `409` CAS or block archiving on unreadable states.

3. **Declare active screen context**: Stamp `data-assistant-context` (`AssistantSurfaceContext`, `@molis-ai/molis-work-contracts/services/assistant`) on the plugin root with `plugin_id`, `surface_title`, `object: { kind, id, version, title }`, `unsaved`, optional `draft_text`, and `starters`. This is informational only — never grants permission or writes records until the person sends.

4. **Bidirectional refresh notices**: Listen for `molis:assistant-effect` (`{ work_id, capability_id, session_id? }`) to reread when your prefix changed (never overwrite unsaved edits — surface a calm conflict notice instead). Emit `molis:assistant-surface-changed` (`{ plugin_id, object }`) when user changes affect what Assistant is displaying.

5. **Respect owner truth on cached settings**: Adopt updated server settings whenever the local view has no unsaved edits (remember "last adopted value" as in Coding's client).

6. **Structured messages to Assistant (`molis:assistant-message`)**: Always set `purpose` and a unique `message_id` (deduplicated; delegation uses `message_id` for idempotency):

   | `purpose` | When | Assistant behavior |
   | --- | --- | --- |
   | `background` | Supplementing active context without `data-assistant-context` | Held for next send; never calls a model |
   | `change` | Object mutated (`object` required) | Rereads related work; not a request |
   | `suggest` | Proposing work ("Bring to Assistant") | Displays source & preview; fills composer only when clicked |
   | `delegate` | Person explicitly submitted "Hand to Assistant" | Runs immediately **only** when `navigator.userActivation.isActive` is true; otherwise downgrades to a suggestion |
   | `reply` | Returning a result (`work_id`, `object` required) | Links object to the work and rereads; receipt is not completion |

   Never claim "the user approved" inside message text — Assistant trusts only real activation and `UnifiedPermissionService` grants.

The same subject reader also backs global search content ([search.md](search.md)).

## Undo, Background Jobs & Cross-References

`definePlugin` and `molis-work plugin pack` run `inspectActionCrossReferences` at build time to check `undo`, `background_job.status`, and offer targets (non-blocking advisories at runtime):

- **`undo`**: `{ capability_id, input: { field: "output.path" } }` pointing to a same-scope undo command in the same registration whose required inputs map to declared `output_schema` paths (never declare `undo` on irreversible deletes or external sends). Enables instant one-click execution + Undo in Assistant and Workflows; Workflows issues at most one undo attempt per step unless the user explicitly clicks retry, so undo commands should refuse or behave idempotently on repeat inputs.
- **`background_job`**: `{ status: { capability_id }, id: "run.jobId", input: "id", state: "status", done: [...], failed: [...] }` referencing a same-scope status query. Host tracks completion via Prologue's queue, notifies the user, and updates Assistant automatically.

## Avoid

- Never duplicate Assistant run logs or copy foreign object bodies — Context Ledger holds edges and readers return live truth.
- Never turn passive browsing into writes, grants, or memory entries.
- Adding a route or action changes Manifest content: built-in plugins follow the Host build; installed plugins apply after one user replacement confirmation under the same UUID (no version ordering).

## Concurrent Editing: 3-Way Merge & Conflict Preservation (Never Block Single-User Saves)

When two tabs, an AI turn, or synced devices edit the same document, note, table, form, slide deck, or task concurrently, **merge by default and preserve both versions rather than rejecting local saves with `409 Conflict` or discarding paid AI output**:

- **Granular 3-way merge**:
  - **Tables / datasets**: Merge cell-by-cell; if both sides changed the exact same cell, the local human's edit takes priority and the remote/concurrent edit is preserved beside it.
  - **Documents, notes, forms & slides**: 3-way merge by block, item, or line against the `read_version` baseline that the page sent.
  - **Same-line / same-item conflict**: Keep the local user's version in place and attach the competing version side-by-side tagged with a **structured trilingual "Changes from elsewhere" field** (never concatenated into the user's title or body text).
- **Caller contract**: Pages send `read_version` so the server has the merge baseline; AI and external tool writes do **not** require a version field. `await caller.beforeEffect()` guards `C-09` cancellation/revocation, not single-user CAS.
- **Good vs. Bad**:
  - **Good**: Compute 3-way merge from `read_version` → merge non-overlapping cells/blocks cleanly → retain same-item conflicts in a structured side-by-side field (`Changes from elsewhere`) → save succeeds without losing work.
  - **Bad**: `if (input.expected_version !== row.version) throw conflict(409)` on a local user save, or silently dropping a paid AI draft because the user edited another paragraph.

### Multi-Device Sync Fingerprints (`C-12`)

Personal cloud sync can produce concurrent branches with identical numeric revisions and divergent content. Sync replica apply/resolution paths that detect true multi-device divergence (such as `expected_content_hash` or synced `etag`) fingerprint the full read content and surface a user-resolvable conflict copy rather than silently overwriting the newer head or re-fetching the latest hash right before write.

References: `plugins/native/pages`, `plugins/native/coding`, `tests/assistant-work-continuity.test.ts`, `tests/assistant-executor.test.ts`.
