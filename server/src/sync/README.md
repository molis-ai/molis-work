# Server sync module

The Rust library in `server/Cargo.toml` owns personal replication and the team catalog and guidance streams. Its `fetch` and `scheduled` entrypoints are called by the Cloudflare Worker in `apps/sync-worker`.

## Request admission

`access.rs` applies IP admission, the capacity binding, schema validation, Auth, account admission and write mode. Reads and writes share one cached v1 baseline check (30 seconds per isolate); a storage or schema failure on any route invalidates it. Request handling never compares trigger text.

Account capacity comes from the operator binding `SYNC_QUOTA_BYTES` (a non-negative safe integer). Without the binding the Worker uses its one code fallback, 100000000 bytes (`quota.rs`, user decision 2026-12-05). Only an undefined binding takes the fallback: a binding that is present but is not a string holding a non-negative safe integer (a JSON number included) returns 503 `SYNC_INVALID_QUOTA` before Auth. Each charged write (event or blob reservation) publishes that value to `sync_quota` for its space in the same D1 transaction, and the admission triggers compare against it, so a changed binding applies from the next write. A space with no published capacity admits no charged bytes. One blob holds at most 24 parts of 4 MiB (100663296 bytes, `blob_store::MAX_PARTS`), because `complete` reads and hashes every part in one request. This is a physical per-request floor, not a business quota: it stays fixed whatever the account capacity is. Policy, history, trash and blob control bodies are read as a bounded stream of at most 530000 bytes. The fresh development baseline lives in [0001_sync.sql](../../migrations/0001_sync.sql).

In signed mode, GET requests to `/v1/round`, `/v1/changes`, `/v1/quota`, `/v1/blobs/status` and `/v1/blobs/chunk` may use an Auth read proof. The Worker verifies issuer, audience, scope, token hash, time window and Ed25519 signature before caching the subject and expiry by issuer, application and token hash. The cache expires at the proof's expiry (maximum lifetime 30 seconds). A JWKS refresh that retires a key invalidates cached identities. Other routes use live Auth. Both modes derive the database space from the verified subject. Blob reads also require the current collection selection.

A request carrying `X-Molis-Team-Id` revalidates the live Auth session, tenant membership, role policy and Billing seat before accessing that tenant. A conditional Auth response may reuse the verified body only after Auth responds to the current request. The tenant space is derived from the verified issuer, application and tenant. Billing supplies its capacity. Expired entitlement with an independently confirmed seat is read-only, and explicit seat or membership revocation denies reads and writes. Team round and status responses expose the effective read-only state, including the operator write mode.

## Policy and namespaces

`PUT /v1/policy` reads `spaceId`, `revision` and, for each selection, `plugin_uuid` and `collection_id`; any other field is ignored and stored unchanged. A collection's namespace is exactly `["<plugin_uuid>","<collection_id>"]`. A selection without `plugin_uuid` is refused; no older field is read in its place. A selection may carry `cascade_children: true`, which the desktop Host sets only on the project catalog: its namespaces are recorded in `sync_policy.cascades`, and when maintenance permanently purges one of their keys it also purges every other collection's key whose JSON-array key starts with that key, releasing their bytes and attachments. Maintenance matches no package or collection name.

Only a team owner or admin can update tenant policy. The tenant stream admits the Projects catalog and project guidance namespaces, with inline, scope-checked DTOs and an empty attachment manifest. The catalog is the only team collection eligible for child cascades. Catalog creation, deletion, recovery and changes to a project's plugin list require the corresponding Auth grants. For a plugin-list change, the role check compares the write to its exact immutable base and the existing storage transaction checks that base against the head.

`GET /v1/team/status` reports the effective grants for deleting, restoring and purging projects and managing their plugin membership. Clients consider these grants together with the response's read-only state.

## Changes and receipts

`POST /v1/changes` accepts a single mutation object, or an envelope with one field `changes` containing 1–20 such objects. A single request retains its 530,000-byte limit and optional `x-molis-sync-after` followup. Batch bodies may occupy up to 2 MiB of UTF-8 including whitespace. Each value retains the 512 KiB limit. Oversized bodies or batches return 413. Empty or malformed batches and a followup cursor on a batch return 400.

The server validates every member, then executes the ordered inserts and receipt reads in one D1 transaction in the authenticated space. It returns `{"receipts":[{"accepted":true,"revision":1}]}` in input order. Identical operations replay their original revisions, including duplicates within a batch. A changed fingerprint returns 409. Any rejected member rolls back the entire batch. CAS, policy, quota and ready-attachment checks run inside the event transaction, which also publishes heads, folds intermediate edits and updates accounting. Live events keep their receipts. A deleted event's receipt remains replayable for another 30 days, after which maintenance can remove it. A single-write replay can still return its receipt after deselection, with the requested followup omitted. The client consumes the ordered change stream to advance its cursor, skipping the owner decode for an exact acknowledged echo.

For a project catalog conflict, a team client can submit one proposed change to `POST /v1/changes/check`. The endpoint checks the current grants and exact selection revision. It publishes no change and creates no receipt. The actual write must still pass its own admission and CAS.

After a rejected catalog write, `GET /v1/changes?namespace=…&key=…` reads the selected team catalog head without consulting the client's collection cursor. The response identifies the tenant space, namespace and project key and includes the current event or an explicit null for a missing key. A purged catalog head continues to return its tombstone.

## Attachments and maintenance

Reserve uses one guarded D1 batch. Chunk PUT and complete take a selection, generation and part snapshot before R2 I/O. One subsequent batch conditionally publishes the checksum or readiness and reads the outcome. Complete verifies single-part objects using their verified checksum and R2 HEAD. Multi-part completion still reads the parts for the whole-object digest. Chunk GET reads a single part and rechecks selection and generation after R2 before releasing bytes. Successful replays may finish in the initial batch. Request admission is additional to these storage counts.

Event triggers insert `sync_event_blobs(space,digest,revision)` and release the references on deletion. Quota breakdown and GC probe this relation by space and digest. Charged bytes include each reserved blob once, with shared blobs attributed to the highest priority of current, trash, then history. Incremental reads still return the original attachment manifest.

Maintenance uses the head expiry, scoped trash, purge and purged-key indexes, the blob age index and the pending-job order index. History lookups use the pin and retention key indexes. Expired versions are selected by retention deadline and rechecked against pins and live heads. Sweeps remove at most 20 expired receipts and 20 completed jobs per pass, respecting account scope. Scheduled sweeps also discover orphan R2 generations.

## Development

Run `cargo test --manifest-path server/Cargo.toml --locked`, `cargo fmt --manifest-path server/Cargo.toml --check` and `cargo clippy --manifest-path server/Cargo.toml --target wasm32-unknown-unknown --all-targets --locked -- -D warnings`. Build the workspace with `pnpm build`; run `npm run build` and `npm test` from `examples/personal-sync-tools` for the local Miniflare D1/R2 suite. From the repository root, run `pnpm test:server` after the Worker build. This manual suite runs `server/tests/*.test.mjs` (including the team and realtime tests) against local bindings. `node scripts/test-inventory.mjs` lists it separately from the Worker CI suite.
