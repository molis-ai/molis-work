# Unified Work Partitions: Storage, Overview, Attention, Push & Dependencies

Personal Space (`personal`) and every project are isomorphic **partitions** ([Unified Work Partitions spec](../../specs/unified-partition-plugins/spec.md)). A plugin installs once per Home and gets its own isolated data slice in each partition where it is enabled. Declarations live in Manifest (`@molis-ai/molis-work-contracts/platform/plugin`), validated by SDK `partitionDeclarationProblems`.

All stateful plugins (official built-in, Studio-authored, and externally installed) use independent partition SQLite libraries (`databases.partition`) and one single `PartitionPluginHost` + `ExtensionHost` — with zero built-in vs third-party storage split and no legacy shared-project or Home-level plugin databases.

## Partition Storage (`databases.partition`)

- **Independent SQLite library per `(plugin_uuid, partition)`**: Declare `databases.partition` (`version`, `schema` using idempotent `CREATE TABLE IF NOT EXISTS`, `read_permission`, `write_permission`). The platform opens `<partition root>/libraries/<plugin_uuid>.db` lazily in **`WAL + synchronous=NORMAL`** on a pooled connection that closes cleanly when idle (`<home>/projects/personal/libraries/<plugin_uuid>.db` in Personal Space; `<home>/projects/<project_id>/libraries/<plugin_uuid>.db` in a project). Two plugins can never share a file. External code packages may also install into Personal Space (`<home>/projects/personal/`) with a clear "runs across all projects" install warning.
- **Two-layer local folder model (action-as-grant, `#38`)**: OS-granted folders stay readable; each project-linked folder has one switch (`read` vs `read_write`, stored in `UnifiedPermissionService` as `dir:write:<workspace_id>`, surviving re-clones and inode changes). Once a folder is set to `read_write`, AI file writes proceed without per-write confirmation (`dir:write:<workspace_id>` grants writes directly; cautious mode applies only to command execution, `#38`). Multiple projects may link the same folder; each project has one always-read-write default working directory (`outputs/<project_id>/`). Read linked folders via `projects.directories.get`; writes in read-only folders refuse with `projects.directory_read_only`.
- **Strict partition isolation (`C-10`/`C-11`)**: Each instance sees only its own partition's `libraries/<plugin_uuid>.db` and `plugin-files/<plugin_uuid>/`. Path traversal (`..`), symlinks, or foreign partition reads are refused; never accept `partition_id` / `project_id` in action inputs.
- **Project deletion**: Deleting a project deletes the partition's entire library cleanly; customize the confirmation line via `databases.partition.deletion` (`{ label, order }`).
- **Cross-partition move & copy (`user` audience only)**: Declare three actions (`defineObjectExportAction`, `defineObjectPutAction`, `defineObjectRemoveAction`):
  - `export`: returns self-contained `{ record, revision }` stripping partition-local refs (folders, Goals, pinned versions).
  - `put`: writes into the target partition (`target_id` for move — accepts identical `sameCarriedRecord` retries and refuses differing collisions; omits `target_id` for copy with `request_id` idempotency).
  - `remove`: removes the original only if `revision` still matches (conflict rolls back the target copy).
- **One idempotent baseline (no platform upgrade engine or schema lock, D11)**: `schema` declares the full current structure with `CREATE TABLE IF NOT EXISTS` (`C-12`). On same-UUID replacement, the platform does **not** refuse changed `databases.partition` schemas (Decision 88 / Ruling 28 D11) — plugins add any new columns/tables lazily on open with idempotent SQL, and breaking replacements can optionally ship as a new UUID using `supersedes` + `services.predecessor` for read-only migration.
- **Cross-partition user preferences (`person_settings.keys`)**: Store preferences shared across all partitions via `{ key, kind: "preference" | "secret_ref" | "connection_ref" | "local_path", portable? }`. Only `preference` may set `portable: true` (`S-person-settings-private`). Accessible only to the local human and your own background tasks (never project Agents, Assistant, or foreign plugins). Subscribe to live/sync updates via `context.services.personSettings.onChange(refresh)`.

```json
{
  "databases": { "partition": { "version": 1, "schema": "CREATE TABLE IF NOT EXISTS todos (...);\n<OVERVIEW_TABLE_SQL>",
    "read_permission": "todo:read", "write_permission": "todo:write",
    "deletion": { "label": { "key": "todo.project-deletion.data" }, "order": 10 } } },
  "person_settings": { "keys": [
    { "key": "default_list", "kind": "preference", "portable": true },
    { "key": "export_folder", "kind": "local_path" }
  ] }
}
```

## Overview Projection & Due Reminders

To surface tasks, events, notifications, briefs, background tasks, or scheduled runs across partitions without waking dormant projects, maintain the standard overview table inside your own partition library:

1. Declare `overview_projection: { kinds: [...] }` (`task`, `event`, `notification`, `brief`, `background_task`, `scheduled_run`; optional `title_text`, optional positive integer `event_window_days` for recurring-event horizons via `overviewEventWindowEnd(now, projection)`, optional `rolling_window: true`).
2. Include `OVERVIEW_TABLE_SQL` (`@molis-ai/molis-work-contracts/platform/plugin`, table `molis_overview_rows`) verbatim in `databases.partition.schema`.
3. Update rows in the **same DB transaction** via SDK `overviewRows(tx)` (`upsert`, `remove`, `removePrefix`), keeping summaries concise (never put full prose in `row_id`, which is exposed to authorized overview readers):

```ts
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
await services.database.transaction(caller.beforeEffect, tx => {
  tx.run("UPDATE todos SET done = 1 WHERE id = ?", [id]);
  overviewRows(tx).upsert("task", { row_id: id, title, status: "done", remind_at: null, updated_at: now });
});
```

- **Zero-wake read-only indexing**: Platform reads via `SQLITE_OPEN_READONLY` without executing plugin code, stamping `(partition_id, install_id)` from the file path. Disabling/uninstalling/deleting removes projected rows immediately.
- **Cross-space visibility**: Ordinary project spaces stay isolated; **Personal Space (`personal`, `<home>/projects/personal/`)** is the sole space with a **Cross-space access** switch + allowed-spaces checklist in **Space Settings** (stored in `UnifiedPermissionService`, instant `C-09` revocation). Pages page `overview.read` via `/api/runtime/overview/read` until `next_cursor === null` (`?openPlugin=<plugin_uuid>&openItem=<row_id>`).
- **Due reminders (`services.due` + `PluginDefinition.onDue`)**: Setting `remind_at` (or calling `services.due.register({ entry_key, due_at })`, listing via `services.due.list({ cursor, page_size })`) wakes only your plugin in that partition and invokes `PluginDefinition.onDue(entries, context)` (works identically for built-in and external plugins, even in dormant partitions). Check `await context.beforeEffect()` inside `onDue` before mutating; rolling-window plugins register `OVERVIEW_REFRESH_ENTRY_KEY` to rebuild their window after downtime (without notifying users). Missed scheduled runs while offline are not backfilled (D14).

```ts
// Register a due wakeup and handle delivery on PluginDefinition.onDue
await context.services.due?.register({ entry_key: `task:${id}`, due_at: dueIso });

// On your PluginDefinition:
async onDue(entries, context) {
  await context.beforeEffect();
  for (const entry of entries) {
    // Handle due entry_key cleanly within context.signal
  }
}
```

## Attention Entries (Items Waiting on the Person)

1. Declare `attention.subjects` (subject types, object kinds, reasons), optional `attention.waiting` (shown in Inbox and "waiting on you"), and `attention:write` permission.
2. Include `ATTENTION_TABLE_SQL` (`molis_attention_entries`) verbatim in `databases.partition.schema`.
3. Write entries inside the business transaction via SDK `attentionEntries(tx, manifest.attention)` (`create`, `setStatus`, `deleteSubject`). Keep `detail` a small plain JSON reference (never a copy of object prose; `__proto__`/`constructor`/`prototype` refused).
4. Add `ATTENTION_SYNC_COLLECTION` to `sync.collections` to sync entries automatically across devices (no custom sync code needed).
5. Read/handle cross-owner entries via `services.attention` (`list`, `listWaiting`, `setStatus`). Always build/parse cross-owner entry keys with `attentionEntryKey(entry)` / `attentionEntryOfKey(key)` (`@molis-ai/molis-work-contracts/platform/plugin-attention`) — never concatenate or split manually.

Human handling (`done`, `dismissed`, `reopened`) wins as long as `seenRevision >= entry.revision`; only a genuine higher revision re-raises an item. Rows are re-validated against Manifest on every read; disabled/uninstalled/refused plugins' entries are hidden (stopped plugins' entries remain readable without waking them).

## Push Declarations (`push.kinds`)

To copy objects from Personal Space into a project (never moving or altering the source), declare `push.kinds[]` naming `kind`, your own `export_action` / `put_action` (`molis.push.{export,put}.input.v1`), `revision` JSON Pointer, `local_refs` (`strip` or `remap`), and optional `children`.

## Market Category & Dependencies

- `market.category`: one of `write`, `plan`, `data`, `media`, `knowledge`, `develop`, `inform`, `automate`.
- `dependencies[]` (max 16, no self or duplicates): `{ plugin_uuid, reason, enable_with?: true, optional?: true }`. `enable_with: true` auto-enables a companion in the same partition (replacing hard-coded companion lists). Failing dependency plugins never block downstream plugins from starting; dependencies never bypass public action contracts.

## Self-Check

- [ ] All business state lives in `databases.partition` (never selecting DB by input `project_id`)
- [ ] Movable objects declare `export` / `put` (`sameCarriedRecord`) / `remove`
- [ ] `overview_projection` includes `OVERVIEW_TABLE_SQL` and updates `overviewRows(tx)` atomically in the business transaction
- [ ] `attention.subjects` includes `ATTENTION_TABLE_SQL`, `attention:write`, atomic `attentionEntries(tx, ...)`, and `ATTENTION_SYNC_COLLECTION` if synced
- [ ] Reminders use `remind_at` / `services.due`, never custom timers
- [ ] Only `preference` keys in `person_settings` set `portable: true`
- [ ] `push` references only your own actions; every dependency has a plain `reason`
