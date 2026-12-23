# @molis-ai/molis-work-sync-journal

Local change journal. It records every write to a SQLite database that is being synced (the `replica` table, sequence numbers, the acknowledged prefix). It also holds the sync replica of the person's own configuration (appearance, blueprints, judgment rules). It only keeps the books and does not transport anything; transport, merging and conflict handling live in `modules/sync-replication`.

## Integration and boundaries

`replica.ts` provides a transactional change journal that borrows the owner's connection, a durable Outbox, cursors and conflict backups. It does not interpret business fields or call the network; a business write must record its change in the same transaction.

Call `initializeReplica(db,true)` (the default) only on first initialization. A database that has already passed the current owner version check may use `initializeReplica(db,false)` to verify existing state. It refuses when the state is missing and does not regenerate the device identity or clear the download position. Work's normal and passive openers use this distinction.

A private owner may inject the contracts `SyncLocalProtection` port into `createSqliteReplica` from a trusted composition root. Pending operations, conflicts and both sides of a recovery body go through the same serializer, which binds a stable key and a purpose and strictly validates UTF-8/JSON on decode. In protected mode the serializer refuses plaintext. When the key is unavailable or revoked, the journal does not clear the queue and does not try a plaintext read. The serializer does not create keys. The owner must pin this mode in its own current database format and composition root, and the provider must additionally bind the Home/space and the collection. The optional technical port is not an upgrader that switches the format of any existing database. Network transport, the shared download cache and the key wiring of the real Work owner still need separate verification.

`createSqliteReplica().inspectReceive` is a read-only look at whether an event currently counts as ignored, cursor catch-up, the person's own receipt, a conflict or applicable. The Host uses it to decide whether asynchronous preparation is needed. It uses the same journal judgment as `receive`; it does not read the business owner and does not change the cursor, the queue or conflicts. An observation is not an admission token: after any wait, `receive` must judge again inside its original transaction. The Host must not use an old observation to get around a new edit or a new receipt. Verified by `tests/replica-dependencies.test.ts`.

`next({deletionsOnly:true})` lets a full-quota sync pick independent deletions while other records stay queued. A frozen forward operation keeps its shape and is not rewritten with a newer local edit to cover an uncertain request; a new change produces the next operation after the original receipt is acknowledged. The filter does not clear the journal, does not advance the cursor, and does not decide across owners whether something is deleted.

`nextConflictedUpload` freezes a held operation for trusted policy inspection. `reconcileRejectedUpload` compares that exact frozen operation with the verified current head under the owner's authorization and transaction. It keeps newer journal entries, seals the discarded owner value through the existing recovery serializer, and preserves the download cursor. A point-read rollback does not call the owner's acknowledged-deletion hook.

`hasReplicaBodies` checks whether the pending, conflict and recovery bodies of this technical journal still exist. Trusted key owners use it. It does not decrypt or create business data.

## Development requirements

- Owns: the change journal table and write bookkeeping (`initializeReplica`, `queueReplicaChange`, `replicaTransaction`, `createSqliteReplica`), the acknowledged prefix and receive disposition, sync body serialization, conflict page reads, the replica of the person's own configuration (`personalConfigReplica` / `personalConfigJournal` / `assertPortableConfig`), and sync error codes.
- Does not own: network transport, sync rounds and scheduling, collection registration and plugin sync services (owned by `modules/sync-replication`); SQLite connections, transaction errors and the Home layout (owned by `packages/storage`).
- Public entry: `@molis-ai/molis-work-sync-journal` (`src/index.ts`, exported through `dist`); contract `@molis-ai/molis-work-contracts/platform/sync-transport`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`. Direction: a low-level platform package. Platform services (appearance, blueprints, permissions) and modules may depend on it; it does not depend on modules or platform services ([package boundary rules](../../docs/system/PACKAGE-BOUNDARIES.md), section 1).
- Invariants:
  - A journal record and its business write commit in the same transaction; when the business write fails, the journal row rolls back with it.
  - `acknowledge` confirms only the matching frozen operation prefix and does not clear later new edits; the acknowledged revision of each key only grows.
  - The replica of the person's own configuration accepts only portable configuration: secrets, connections and local paths do not enter the replica (`assertPortableConfig` refuses them). This check covers only what is sent and received (`authorizeKey`). For values this machine holds itself (viewing, resolving conflicts, putting into and taking back recovery records) only ownership and the envelope are checked (`authorizeHeld`). When this machine's side of a conflict cannot be sent, it carries `local_unsendable`, and choosing the other device's version does not upload it into the cloud history.
- Run after a change: `node scripts/run-tests.mjs tests/personal-sync.test.ts tests/security-invariants-sync-outbound-scan.test.ts`.
- Related handbooks: [docs/platform/STORAGE-AND-EXCHANGE.md](../../docs/platform/STORAGE-AND-EXCHANGE.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).
