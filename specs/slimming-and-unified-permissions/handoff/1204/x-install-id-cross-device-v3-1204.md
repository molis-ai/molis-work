# X 线：安装号那刀 · 跨设备 v3（12-04，v3.1 按方向审阅与安全复看改）

**v3.1 changes (12-04, after `#2574` head 392f41199a):** §B drops `bundled`, reads local only, N1 keeps local traces; §C answers the stop-first question (no: keep the fourth check, one shared judgment); §D adds passive partition sync and the two version comparisons; §E states the record never enters the sync path. Basis: coordinator's direction review and `x-install-id-cross-device-v3-security-review-1204.md` §6.

Facts are checked against worktree `x/113-x2a-extension-host`, head 73a9dbc9c6, merge-base 79a26685a3. Read only, nothing changed.

This note is the current version of §1.5 and §8 item 2 in `x-install-id-cut-plan-1204.md`. In `x-install-id-cross-device-feasibility-1204.md`, **§2 (乙: format digest) and §3 (bundled vs external split) are void**. §1 (today's facts) and §4 (甲) still apply, as amended below.

## 0. Basis

- **User popup 105:** same identity with different content syncs normally, with no pause.
- **User popup 106:** a cross-machine install of the same identity with different content asks once.
- **Coordinator's reading:**
  - A selection is two keys, `(plugin_id, collection_id)`.
  - Delete `publisher_id`, `publisher_signature` and `schema_version`. No format digest, no content digest.
  - Version differences are not compared, paused or prompted.
  - "Not installed here" and "disabled here" stay `unavailable`.
  - (甲) is one platform collection in the personal space, owned by the plugin runtime.

## A. Does "same identity may only add content" hold under sync? **No.** Nothing is cleared silently, but it turns into a conflict every time

There are three receive paths.

**Paths 1 and 2 behave the same way:**

1. **Aggregate** (`plugin-sync-library.ts:64` → `createAggregateReplica`).
2. **Sections** (`plugin-sync-library.ts:65` → `plugin-sync-sections.ts`).

| Step | Code | Behaviour |
| --- | --- | --- |
| Old device receives a copy with new fields | Aggregate: `received()` uses `readFields` / `readRow` over the locally declared `d.columns` and child tables (`packages/plugin-sdk/src/portable-fields.ts:17-26,32-41`). Sections: `plugin-sync-sections.ts:45-47` (`readFields` over wire / project / facts) and `packages/storage/src/project-replica.ts:99,106` (`readFields` over tables, `readRow` over columns) | **Extra fields, child tables and parts are ignored.** Neither rejected nor dropped as a row. The rest is applied |
| Old device applies it | Aggregate: `aggregate-replica.ts:93-118` upserts the whole row over `d.columns`, then deletes and reinserts the children. Sections: `project-replica.ts` `clear()` deletes per project (`:78-80`), then `writeRows` inserts the declared columns (`:50-55`) | **Row-level, not field-level.** The new fields never reach the old device's tables |
| Old device edits the row and sends it | `aggregate-replica.ts:85-92` `read()` and `project-replica.ts:43` `SELECT ${table.columns}` | Only the old columns go out |
| New device receives it | Aggregate: a missing column or child table hits `invalid()` (`syncError('invalid')`). Sections: `replica_columns_invalid` / `replica_tables_invalid` / `refuse()` (`project-replica.ts:99,106`; `plugin-sync-sections.ts:45-47`) | **The copy is rejected.** `replica.ts:246-247` catches it and calls `conflict(event, reason)` into `replica_conflicts`. `readable()` (`:185-191`) keeps the raw copy |
| The person resolves it | `replica.ts:290-303` | Choosing the other copy fails again on the same check. Choosing local sends the new copy back, and the old device drops the new fields again |

**Conclusion:** the new field is not cleared silently; the new device keeps it locally. But on the new device, every edit the old device makes to such a row becomes a conflict, and choosing the other copy never applies. So "only add content" does not hold under bidirectional edits.

**Path 3:** `collection` (`plugin-sync-library.ts:65-69` → `createSqliteReplica` with the owner's own `read` / `apply`). The plugin owns the format, so the platform does not decide; it behaves however the plugin's own `readFields` does.

### Fix (coordinator 12-04: batch-113 must-land; S-line PR before this cut; brief `x-to-s-sync-keep-unknown-fields-1204.md`)

1. **Keep unknown fields.** The aggregate and sections receivers also return the fields not declared locally:
   - extra fields on the record;
   - extra fields on child rows, matched by the child table's `keys`;
   - extra child tables and extra parts.

   Store them in the same apply transaction, in a platform table in the collection's own journal namespace, `${namespace}_replica_extras(key PRIMARY KEY, json)`. Clear it when a delete is applied. In `read()`, merge the stored extras back in:
   - record fields are added;
   - child rows matched by key get their fields back;
   - extra tables and parts are appended unchanged.

   When the old device edits a known column, the unknown fields go back unchanged. A child row deleted locally loses its extras, which is correct.
2. **Treat a missing declared column as "keep local".** This replaces `invalid` for the case where the old device created the row itself and never had the extras:
   - row exists → keep the local value of that column;
   - new row → use the column default.

   Checks on the fields that are present stay as they are: types, JSON, keys, `project_id` scope.

   So "add a column" means "nullable, or has a DEFAULT". That rule goes into `skills/molis-plugin-dev/` as soft guidance only. If a NOT NULL column with no default is missing, the insert fails and becomes a conflict as it does today.
3. **`collection` path.** The SDK adds a sibling of `readFields` that returns the remaining fields, and the Skill says to keep them and send them back.

With 1 and 2 together, "only add content" holds both ways. This has nothing to do with install IDs, so it can land on its own. It is pre-existing behaviour that decision 105 has made visible.

## B. The (甲) record arrives late: no interruption, and Studio is not a special case

### Shape

- Personal-space platform collection, registered in `platform-sync-catalog.ts`.
- `PlatformSyncCollection.owner` (`:9-12`) gets a new value, `'plugin-runtime'`.
- **Key = `JSON([device, plugin_uuid])`.**
  - `device` is the collection library's `replica_state.device` (`replica.ts:48`).
  - Each device writes only its own rows, so there are never concurrent-edit conflicts. If the key were just `plugin_uuid`, two devices replacing at the same time would raise a conflict screen, which counts as an interruption.
- **Value = `{content_digest}` only.** The `bundled` column is deleted (direction review 1, security §6-2): a synced "bundled" is never trusted, so it is not stored.
- **Write points:** the three entries in cut plan §1.6 plus the §1.3 replace transaction. Uninstall deletes this device's row.

### What this device reads (security §6-1)

- **"Does this device have a row for this UUID" reads only this Home's `plugin_accepted_contents`.** This device's rows in the synced collection are written, never read.
- **Receiving an event keyed with this device's `device`:** take it as nothing — do not apply, do not raise a conflict; this device's next write overwrites it.
  - **Feasibility with today's hooks (checked):** only partly.
    - `receive` decides before `apply` (`packages/storage/src/replica.ts:236`, `receiveDecision` `:100-117`). With an unsent local change for that key it returns `conflict` (`:115`), unless the owner sets `mergesConcurrent` **and** no copy of ours is in flight (`!out`).
    - So owner `mergesConcurrent: true` + an `apply` that is a no-op for this device's keys covers the case with no copy in flight: `setHead(event)` (`:246`) moves the base, and the local row goes out on top of it.
    - **Not covered:** a forged own-device event arriving while our own copy is in flight (`replica_outbox` row with another `operationId`) still lands in `conflict` at `:115`. `authorizeKey` can only throw, which fails the receive rather than dropping it.
  - **So full silence needs a small storage primitive** (storage owner, not this cut's code): an owner predicate checked before `receiveDecision`, e.g. `ownedLocally(key)`, giving a disposition "take the revision as head and cursor, apply nothing, raise no conflict, keep the local outbox". Whether the server then accepts our in-flight copy with its older base is **not checked** (`server/src/sync/change_store.rs`). Until it lands, the remaining case is one conflict screen, reachable only by the server or a device in the same space forging this device's key.
- **Rows left by devices no longer in use** (Home rebuilt with a new `device`): they may cause at most one extra question per later install of that UUID with different content. Stated in the PR body; no cleanup is added (direction review 1).

### When it asks

- **Only at preview, and only when this device has no row for that UUID** (local Home table, above).
  - The question is asked if another device's row has a `content_digest` different from the preview's.
  - The wording is 106's: 「这会替换已有的『X』，并沿用它的数据和授权」.
- **When there is a local row:** the §1.3 local replace question already applies. No cross-device sentence is added. It stays one question.
- **When the preview is bundled, it does not ask** — judged only on this machine (direction review 1, security §6-2):
  - the preview bytes come from this machine's bundled folder (`apps/local-host/src/plugin-install-service.ts:38,86-87,113`; the input gives only `bundled: {plugin_id}`, the Host reads the bytes), **or** the UUID is in this machine's reserved-ID set;
  - the other device's row is not consulted for this. A difference then comes from different app versions, and asking would make every app update look like a replacement.
  - It is not a security gate: S-75 looks only at this machine's bundled folder and **this Home table's `origin='release'` row**, never a synced row.
  - Cost accepted: the rare case where the other device runs a foreign package under a UUID this app now reserves is not asked either (same class as a held-back record).

### Late arrival

- **The record arrives after install:** nothing happens. No pause, no question, no notice. Both devices keep their own content and sync normally (105).
- **The record arrives between preview and confirm:** do not re-judge the synced part.
  - Cut plan §9 N1's re-judge at confirm keeps **every local trace** (security §6-3): this Home's `plugin_accepted_contents` row and digest, the `plugin:<uuid>` grants (exact `subjectKey`), any partition record or tombstone, `libraries/<uuid>.db`, Home connections — the list in cut plan §1.2. Only the cross-device part (the synced record) is removed from it.
  - Otherwise a late record would make confirm fail with `plugin.preview_unknown`, which is exactly an interruption. Swapping the package between preview and confirm is impossible anyway: the bytes stay in memory (`plugin-install-service.ts:295`) and confirm installs exactly that preview (`:342-347`).
  - If the preview already asked the cross-device question and the person agreed, confirm carries that agreement and does not ask again.
  - A record held back by the server only costs the question: accepted risk under 106 (coordinator 12-04), nothing added.

### Studio edits on another device

- **Never interrupts.**
  - Saving in Studio on B is a local replacement on B: same UUID, new digest.
  - B writes its own row, and the row syncs to A.
  - A has its own row and never previews anything, so it never asks.
- **There is no need, and no way, to tell the source apart.**
  - After this cut there is no publisher or signature field. `studioPublisherIdentity` (`apps/local-host/src/installed-plugin-publisher.ts:76`) goes with the signatures.
  - A Studio package and a package from elsewhere look the same: one UUID and one digest.
  - "Asking only at preview when there is no local row" already avoids interrupting Studio edits.
- **The only case that asks:** A has never installed X, B has, and A now imports a package of X that is a different copy from B's. That is a genuine cross-machine install of the same identity with different content (106).

## C. `runtime-sync-discovery.ts:46-53`: can stop-first replace the fourth check? **No** — keep it, with one shared judgment

**Question (direction review 2):** can §1.3 run 「先停掉持有这个 Home 库的激活 → 写 Home 那一行 → 重启」 so that no D1 instance ever runs while the Home row is D2?

**Answer: no, not without adding a Home-wide start barrier.** File:line:

1. **Starts are per supervisor and lazy.** `ensureStarted` (`packages/plugin-runtime/src/supervisor.ts:465-472`) restarts on demand, guarded only by that supervisor's own `#epochs`. Callers start it from anywhere: routes (`routes.ts:171`), events (`events.ts:356`), sync binding (`sync-binding.ts:28`). Each project's supervisor is its own object; nothing serializes starts of one UUID across the Home runtime and project supervisors.
2. **So stop-first leaves the same window, moved.** Between "stop every loaded activation" and "write the Home row", any project can start the plugin: its record is D1 and the Home row is still D1, so the activation check passes. After the Home row becomes D2, that instance keeps running D1. Restarting "the ones we stopped" misses it; re-enumerating after the write still leaves it running D1 until reached — the window §C v3 described.
3. **Activation checks once; only a per-call check closes it.** The activation invariant (record digest = Home row) is read at `#activate` (`supervisor.ts:520` onward, where the cut adds it). A running instance is never re-checked unless the binding checks per call. `guardBinding` already checks before and after every call (`sync-binding.ts:54`), so a fourth condition there closes the window with one row read and no new lock.
4. **Closing it by ordering instead would need a new Home-wide per-UUID start/replace lock** across all supervisors — more machinery than one read, and a second serialization path next to the single-Home write lock. Not proposed.

**So, as v3 had it, but tightened:**

- **Fourth condition in `sync-binding.ts` `check()`** (`:33-41`; P writes, X co-reviews): the record's `content_digest` equals this Home's `plugin_accepted_contents` row.
- **It calls the same judgment function as activation** — one exported function in `packages/plugin-runtime` (e.g. `acceptedContentHolds(record)`, reading the Home row by `plugin_uuid`), used by `#activate`, by `check()`, and by passive partition sync (§D). No second copy of the rule.
- `RuntimeSyncAuthority` (`sync-binding.ts:18-21`) gets the reader it needs; the Host supplies it from the Home table, never from a synced value.
- **This is a local activation invariant, not a cross-device comparison** (security §7). It reads only this Home's table.
- **Then delete the discovery comparison** (`runtime-sync-discovery.ts:28,46-53`): `homeOwners` becomes a `Set`, `incompatible` goes, the `pluginManifestDigest` import goes if unused. Keep `if (prior) return` (one Home library keeps one journal). Suggested: skip entries whose `available()` is false when deduping, so a not-yet-restarted old partition does not take the slot (security §7).

## D. Changes added to this cut (on top of cut plan §2)

| Location | Change | Who |
| --- | --- | --- |
| `apps/local-host/src/plugin-sync-database.ts:9-14` `pluginSyncNamespace` | `sha256(JSON([plugin_uuid, collectionId]))`. This is the technical table prefix inside the plugin library and is not on S's list | X |
| `plugin-sync-database.ts:87-90` `pluginSyncBusinessRecord` | Remove `publisher_signature` | X |
| `plugin-sync-library.ts:33-35` | Pass only `plugin_id` + `collection_id` to `pluginSyncAuthority` | X |
| `server/src/sync/policy.rs:29-53` + tests from `:69` | Field list becomes `["plugin_id","collection_id"]`. Dedupe identity becomes these two keys. Namespace is built from them | X writes, S reviews |
| `modules/sync-replication/src/policy.ts:13-23`, `namespace.ts:3` | Two keys. Rewrite the `:17` comment: there is no "switch version" any more | X |
| `apps/workbench/src/settings-sync.ts:34` | Delete the duplicate namespace build. Use the server's `namespaces`, or import the shared function | X |
| Registration points: `platform-sync-catalog.ts:14-40`, `personal-catalog-sync.ts:15`, `builtin-sync.ts:18`, `plugin-sync-sections.ts:85`, `runtime-sync-discovery.ts:41-42,84`, `runtime-sync-registration.ts:17,26,44`, `plugin-sync-authority.ts:8` | Two keys only | X |
| `platform-sync-catalog.ts:9-12` and the new collection | `owner: 'plugin-runtime'`, plus the "已接受内容" collection (shape in §B) | X |
| `packages/contracts/src/platform/plugin-sync.ts:5` | Delete `schema_version`; run `api:update` | X writes, C reviews |
| `apps/sync-worker/test.mjs:45-110`, `testing.mjs:45-46`, seven `*.test.mjs` | Replace the 5-tuple everywhere with one helper | X |
| `runtime-sync-discovery.ts:28,46-53`, `sync-binding.ts:33-41` `check()` | §C: fourth condition via the shared activation judgment; delete the discovery digest comparison | X; P writes `check()` |
| `packages/plugin-runtime/src/sync-binding.ts:38` | Delete `current.version !== installed.version`, the two publisher comparisons, and the `install_id` / `installation_generation` comparisons (security §6-5, direction review). After the cut neither field exists (cut plan §0: record key `(partition_id, plugin_uuid)` with `revision`; the in-memory lease `PluginActivation` replaces `installation_generation`). `check()` keeps: `instance.active()` = `activationLive()` (is this the same live activation), the record's `revision` equal to the one read at bind (has the record changed since: replace, reinstall, enable/disable all bump it, §1.4), state `running`, `plugin_uuid`, grant, and the §C judgment. Both are local-only: never synced, never part of a grant subject (spec :149 holds — identity is `plugin_uuid` alone) | X writes, P reviews |
| `apps/local-host/src/passive-partition-sync.ts:25-41` | Delete the `version` (`:33`), `manifest_digest` vs definition (`:34`) and publisher (`:35-36`) comparisons. Check state, the record's `revision` equal to the one read at bind (no `installation_generation`: it is gone; a passive partition has no activation, so no `activationLive()`), grants, and the **same** activation judgment as §C, so a partition marked "待替换" stops passive sync too (security §6-4). The definition comes from `PartitionPluginHost.syncOwner` (`partition-plugin-host.ts:272-277`) | X |
| `packages/storage/src/replica.ts` (S's sync-layer PR, before this cut) | Primitive for silently taking own-device keys (§B "What this device reads"); this cut's (甲) owner only sets it | S (coordinator 12-04) |

**Not touched:** `local-protection.ts:38` and the desktop `schema_version`.

**Existing policies:** their selections become unknown under the two-key shape. This is the pre-release stage, so there is no migration: the person re-selects with one click on the settings page (`user_action`). No automatic switch.

## E. S- rows (amending cut plan §4)

- **Cross-device sync (new row, M7) changes:**
  - Before: same UUID with a different signature means the devices do not feed data to each other.
  - After: same UUID with different content shares one namespace and syncs normally (105).
  - The refusal that remains: the receiver reads and writes only by the namespace it computes locally. Neither a plugin nor the server can feed data from another UUID's namespace into it.
  - The PR body lists this as a **change**, not as "still holds".
- **The (甲) collection never enters the sync binding path.** Discovery, `bindRuntimeSyncCollection`, `check()` and passive partition sync never read it; it is read only at install preview (106). Written in the row so nobody later turns it into a sync gate (security §5, §7).
- **New row: the (甲) record is a hint, not a gate.** A forged record or one held back by the server only changes whether a question is shown. It cannot get data into another namespace. Test: forge a row from another device with a different digest, then confirm the namespace and the data are unchanged.

## F. Not in this cut, registered as BL

- **BL (X line, wave 3):** the settings page's 「不可用集合 N 个」 (`settings-sync.ts:207-208`) should name the plugins and the reason ("not installed here" / "disabled here"). This cut does not do it.
- ~~BL (storage owner)~~ **Coordinator 12-04: batch-113 must-land, not a BL.** S line owns it and opens a small PR, ordered after the UUID library cut and before this cut. Brief: `x-to-s-sync-keep-unknown-fields-1204.md`. This cut's `113.md` row records it as a batch item.

## G. Changes to the cut plan

- **§1.5:** points to this note, and the 「统筹倾向 (乙)」 paragraph is void.
- **§4:** the cross-device row follows §E.
- **§8 item 2:** settled; points to this note.
- **§9 N1:** remove only the synced (cross-device) part; keep every local trace (§B, security §6-3).

## H. Coordinator rulings (12-04)

- **§A:** must land in batch 113, owned by the S line and ordered before this cut. See the brief.
- **§B:** accepted. Still pending:
  - whether the §9 N1 change goes ahead waits on the security re-review;
  - the coordinator leans toward judging `bundled` only by this machine's reserved-ID set, not by the synced value. The re-review will check this.
- **§C:** accepted. Goes into the X / P split table for this cut; P writes the fourth `check()` condition.
- **§F BL** (naming the unavailable plugins): accepted as a BL.

## I. v3.1 answers to the two 12-04 reviews

| Item | Where | Status |
| --- | --- | --- |
| Direction 1: drop `bundled`; bundled = local folder or local reserved ID; value only `content_digest`; dead-device rows cost at most one question, PR body says so, no cleanup | §B | done |
| Direction 2: stop-first? | §C | **No** — per-supervisor lazy starts (`supervisor.ts:465-472`), no cross-supervisor lock; fourth check kept, via the activation's own judgment function |
| Direction 3: A forwarded to S | §A | no change |
| Security 1: local-only reads; own-device events dropped silently | §B | local-only reads done; the primitive for full silence goes into S's sync-layer PR (coordinator 12-04, not a BL); behaviour and test appended to `x-to-s-sync-keep-unknown-fields-1204.md` §5 |
| Security 2: delete `bundled` | §B | done |
| Security 3: N1 keeps local traces | §B, §G | done |
| Security 4: passive partition sync | §D | added, with the same judgment |
| Security 5: version comparisons | §D | `sync-binding.ts:38`, `passive-partition-sync.ts:33-36` deleted; replaced by `revision` (+ `activationLive()` for running instances). `installation_generation` does not survive the cut (coordinator's clarification, 12-04) |
| Held-back record | §B | accepted risk under 106, nothing added |
