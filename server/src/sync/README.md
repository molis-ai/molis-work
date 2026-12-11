# Server sync module

The Rust library in `server/Cargo.toml` owns personal sync. Its `fetch` and `scheduled` entrypoints are called by the Cloudflare Worker in `apps/sync-worker`.

## Request admission

`access.rs` applies IP admission, schema validation, Auth, account admission and write mode. Reads and writes share one cached v1 baseline check (30 seconds per isolate); a storage or schema failure on any route invalidates it. Request handling never compares trigger text.

In signed mode, GET requests to `/v1/round`, `/v1/changes`, `/v1/quota`, `/v1/blobs/status` and `/v1/blobs/chunk` may use an Auth read proof. The Worker verifies issuer, audience, scope, token hash, time window and Ed25519 signature before caching the subject and expiry by issuer, application and token hash. The cache expires at the proof's expiry (maximum lifetime 30 seconds). A JWKS refresh that retires a key invalidates cached identities. Other routes use live Auth. Both modes derive the database space from the verified subject. Blob reads also require the current collection selection.

## Billing and storage

Only Auth's verified subject selects the personal WORK / USER entitlement. The server forwards the bearer token to the configured Billing origin with redirect following disabled. It reads `POST /api/v1/entitlements/check` for quota, rounds with quota enabled, reservations and charged mutations, once per request including a batch. `GET /v1/round` defaults to `quota=1`. An authenticated `GET /v1/round?quota=0` returns the same policy and selected heads with `quota: null` and skips both the Billing call and the usage query. A cached Auth proof never caches capacity. Catalog prices, tenant seats and client parameters cannot grant personal capacity.

Inactive plans, unassigned seats and disabled sync yield zero new capacity. Existing usage remains visible even above the limit. Missing or malformed upstream responses fail closed without inventing a plan. Available downloads, cleanup and zero-byte tombstones do not consume additional capacity. A reservation charges the full attachment before any part upload. Completing that generation does not charge it again.

`admission_limit` records the verified byte ceiling on each insert. Both D1 guards compare against the same per-space ledger inside the transaction. Old rows never authorize another insert. Replays do not re-charge, and a reduced limit does not erase retained data.

## Changes and receipts

`POST /v1/changes` accepts a single mutation object, or an envelope with one field `changes` containing 1–20 such objects. A single request retains its 530,000-byte limit. Batch bodies may occupy up to 2 MiB of UTF-8 including whitespace. Each value retains the 512 KiB limit. Oversized bodies or batches return 413. Empty or malformed batches return 400.

The server validates every member, then executes the ordered inserts and receipt reads in one D1 transaction in the authenticated space. It returns `{"receipts":[{"accepted":true,"revision":1}]}` in input order. Identical operations replay their original revisions, including duplicates within a batch. A changed fingerprint returns 409. Any rejected member rolls back the entire batch. CAS, policy, quota and ready-attachment checks run inside the event transaction, which also publishes heads, folds intermediate edits and updates accounting. Live events keep their receipts. A deleted event's receipt remains replayable for another 30 days, after which maintenance can remove it.

A single mutation or a batch for one exact namespace can include `x-molis-sync-after` with a nonnegative safe integer cursor. Mixed-namespace batches with a cursor and invalid cursors return 400 before commit. On success the response adds `followup: { after, page, quota }` beside the single receipt or batch receipts. The page uses the normal change feed selection and size limits and observes the same D1 snapshot as its usage. A replay after deselection can return existing receipts with no followup. The client consumes the returned events in stream order and advances through the normal receive path. An exact acknowledged echo can skip owner decoding.

For a team project catalog conflict, `POST /v1/changes/check` evaluates one proposed mutation against the current team grants and collection selection. A successful response with `allowed: true` leaves the conflict open for the user. The check creates no receipt and publishes no change. The actual write checks policy again.

After a catalog mutation receives `403 TEAM_POLICY_DENIED`, the client reads `GET /v1/changes?namespace=…&key=…` for that team's selected catalog. The response identifies the space, namespace, and key and includes the current event or an explicit null for absence. The client can restore that key while preserving unrelated queued edits and the collection cursor.

## Attachments and maintenance

Reserve uses one guarded D1 batch. Chunk PUT and complete take a selection, generation and part snapshot before R2 I/O. One subsequent batch conditionally publishes the checksum or readiness and reads the outcome. Complete verifies single-part objects using their verified checksum and R2 HEAD. Multi-part completion still reads the parts for the whole-object digest. Chunk GET reads a single part and rechecks selection and generation after R2 before releasing bytes. Successful replays may finish in the initial batch. Request admission is additional to these storage counts.

Event triggers insert `sync_event_blobs(space,digest,revision)` and release the references on deletion. Quota breakdown and GC probe this relation by space and digest. Charged bytes include each reserved blob once, with shared blobs attributed to the highest priority of current, trash, then history. Incremental reads still return the original attachment manifest.

Maintenance uses the head expiry, scoped trash, purge and purged-key indexes, the blob age index and the pending-job order index. History lookups use the pin and retention key indexes. Expired versions are selected by retention deadline and rechecked against pins and live heads. Sweeps remove at most 20 expired receipts and 20 completed jobs per pass, respecting account scope. Scheduled sweeps also discover orphan R2 generations.

## Development

Run `cargo test --manifest-path server/Cargo.toml --locked`, `cargo fmt --manifest-path server/Cargo.toml --check` and `cargo clippy --manifest-path server/Cargo.toml --target wasm32-unknown-unknown --all-targets --locked -- -D warnings`. Build the workspace with `pnpm build`; run `npm run build` and `npm test` from `examples/personal-sync-tools` for the local Miniflare D1/R2 suite. From the repository root, run `node --experimental-vm-modules --test server/tests/*.test.mjs` against the built WASM for instrumented request, proof and query-plan regressions.

GET /v1/trash/heads accepts an exact namespace, policyRevision and a JSON array of up to 20 recycled keys in keys. It joins the current authenticated space policy and deleted heads in one D1 statement. Only the server supplies server_purged_at. A disabled or stale selection cannot produce proof. Read-only mode returns an empty proof set. Expiry does not change event cursors or incur a Billing lookup.

History keys and trash rows include a nullable `titleRevision` for authorized title lookup. Keys identify a live or retained version and trash identifies a restorable pre-deletion version. The client verifies the key, revision and head again before displaying content. The server stores no additional plaintext title.

## Team spaces

The optional `X-Molis-Team-Id` header scopes a sync request to the verified tenant. The
Worker uses the same D1/R2 namespace on every team member's device and derives it
independently of the personal namespace. Team collections accept only project catalog
and guidance JSON. Create projects directly in the team space. Whole-project copying is
available from a local space into a personal space. Billing and live membership are
checked on every route.

Bind the Auth Worker internal entrypoint as `AuthInternal` and provision the
`AUTH_INTERNAL_SECRET` Worker secret for its `X-Molis-Internal-Secret` header.
The role policy is scoped to `molis-work` and refreshed using its ETag. Configure
the public `AUTH_ORIGIN` and `BILLING_ORIGIN` as for personal sync.

For a TENANT without a current service period, Billing returns `active=false`,
`seatAssigned=false` and `entitlements=null`. The entitlement check separately reports
`mySeatAssigned`. A retained seat permits reads and authorized cleanup, and new writes
return `TEAM_SYNC_READ_ONLY`. An explicit false seat proof triggers `TEAM_SEAT_REVOKED`.
Missing or malformed proof keeps the local replica and blocks cloud access. During an
active period, `seatAssigned` determines access and a contradictory seat proof is rejected.
The team status view takes its plan identifier from Billing's `planId`.

The status view reads `data.available` from `GET /api/v1/credits/balance` for the
WORK/TENANT owner. An unavailable balance appears as unknown. Work uses its product
session for Billing. The private seat-management API requires a Billing console session.
