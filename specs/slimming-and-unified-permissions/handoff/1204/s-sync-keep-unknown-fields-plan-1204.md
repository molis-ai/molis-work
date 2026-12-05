# S: plan for the small PR "sync keeps unknown fields" (12-04)

Start: after the UUID cut lands; branch off main. Spec: `x-to-s-sync-keep-unknown-fields-1204.md`.

## ① Unknown fields are kept and sent back (aggregate, sections, collection)

**SDK.** `packages/plugin-sdk/src/portable-fields.ts` gets one function, `splitFields(input, columns) → {fields, rest}`.
- `readFields` and `readRow` become thin callers of it, so there is one rule.
- The `collection` path (plugin-owned format) can use the same function.

**Storage.** `REPLICA_SCHEMA_SQL` (`packages/storage/src/replica.ts`) gains `replica_extras(key TEXT PRIMARY KEY, json TEXT NOT NULL)`.
- It lives in the collection's own journal namespace, like the other `replica_*` tables.
- The value is JSON only. Its keys never become column names or SQL.
- Writes happen in the same apply transaction, and applying a delete removes the row.

**On `read()`**, the stored extras are merged back:
- record fields are added, but declared columns win;
- child rows matched by the child table's keys get their fields back, and a locally deleted child row sends nothing;
- unknown child tables or parts are appended unchanged.

**Limits.** No new limit. Extras travel inside the copy, so the existing per-copy byte limit on receive and on read (`replica_limit`, and aggregate's own limit) counts them.

## ② A missing declared column keeps the local value

**Aggregate.** The whole-row `INSERT … ON CONFLICT DO UPDATE SET` lists only the columns present in the copy.
- On an existing row, missing columns keep their local value.
- On a new row, they take DEFAULT or NULL.
- A NOT NULL column with no default fails the insert and becomes a conflict, as today.

**Sections.** Today they clear by project, then write. Instead:
- upsert each row with only its present columns;
- delete that project's rows whose keys are absent from the copy;
- leave a child table the copy doesn't know about untouched.

**Checks on present fields are unchanged:** types, `_json`, non-empty unique keys, `project_id` scope.

**PR body.** List "refusal becomes allowance" with old behaviour, new behaviour, basis (user decision 105) and the invariants kept. Each gets a test.

**Soft guidance only, no runtime refusal.** A synced column is only ever added, and must be nullable or have a DEFAULT; never rename or delete one. This goes in:
- `skills/molis-plugin-dev/`;
- the Studio Advanced Settings text;
- docs.

## ③ Owner keeps its own keys (`ownedLocally`)

Add optional `ownedLocally?(key): boolean` on the replica owner.

**Where it is checked.** In `receive`, `inspectReceive` and `classify`, after ignore/cursor/acknowledge and before the conflict and apply branches:
- the event for our own `operationId` is still `acknowledge`;
- a matching key gets a new disposition, `own`.

**What `own` does:**
- `setHead(event)` and advance the cursor;
- no `apply`, no `replica_conflicts` row;
- `replica_changes` and the outbox stay as they are.

**Re-asserting our row.** If nothing of ours is pending for the key, `queueReplicaChange(key)`. Our row then goes out again on the forged revision, so the server's latest copy is ours again. Without this, a forged event with no local edit pending would stay the latest copy on the server.

## Server fact (`server/src/sync`)

**An in-flight copy with an old base is accepted.**
- `insert_event.sql` only deduplicates by the operation's receipt. `base` is stored and never compared, so the server rejects nothing as stale.
- The copy gets a new, higher revision.
- `acknowledge` needs only `revision > mutation.base`, which holds.
- Other devices apply by revision and ignore base.

**History folding.** `fold_continuous_edit` uses `base` only to fold our own earlier draft (revision = old base, within 5 minutes) out of history. The forged revision stays in history. Head is ours.

**Result:** no loop and no Rust change. I'll keep a client test for "forged arrives while our copy is in flight, then our copy is acknowledged at a higher revision".

## Tests (merged into owner files)

- `tests/sync-*`, the replica owner test, and the sections and aggregate test files.
- Cases:
  - old device edits and sends back: the new field survives with no conflict (aggregate and sections);
  - an old-created row gets DEFAULT or NULL;
  - extra child tables and parts round-trip;
  - delete cleans extras, a locally deleted child sends nothing, extras count in the byte limit;
  - present fields still refused (type, JSON, empty key, other `project_id`);
  - `ownedLocally` with our copy in flight and without one.

## Coordinator approval and conditions (12-04)

Approved; start after the UUID-library cut. Conditions:
1. Point 3 (re-queue our own row when nothing is pending locally) needs ping-pong protection:
   - re-queue only when the received content differs from the local row; same content only takes head and cursor;
   - answer with file:line whether two devices can end up with the same device id (whole Home copied to another machine, a backup restored onto a second one);
   - if they can, either prove the id is renewed on those paths, or cap the re-queue: one resend per key after someone else rewrites it, then one content-free diagnostic, no more sends;
   - tests: one forged event → exactly one resend; N forged events in a row → at most N resends, no self-excitation.
2. Point 2: list every refuse→accept change in the PR body (old refusal, new behaviour, what is still refused, its test).
   - Each gets an assertion that NOT NULL with no default still goes to conflict.
   - Sections change from "clear then write" to "delete only rows missing from the replica".
   - Test: local extra rows in unknown child tables survive; rows the other side deleted in known child tables are deleted.
3. Point 1: extras are only stored and read as JSON, never as column names or SQL.
   - Test with malicious key names (quotes, semicolons, an overlong key).
   - Extras count toward the existing byte limit, with an assertion that an oversize payload is refused.
After the PR opens: a security-level review, X co-review (cross-device v3.1 depends on it), and a separate full-suite round. Show the coordinator the soft-guidance text (skills, Studio Advanced Settings, docs) before finalizing.
