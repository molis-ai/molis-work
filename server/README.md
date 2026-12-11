# Molis Work cloud server

This Rust library serves personal sync and team discussions. Sync uses D1 and R2. Discussion rooms, topics, messages and read positions live in D1. The Cloudflare Worker registers the fetch and scheduled event handlers in [apps/sync-worker](../apps/sync-worker/README.md).

## Development requirements

Keep D1 migrations in `migrations/`. Run formatting and WASM Clippy against `Cargo.toml`, then build and run the Worker integration tests in `examples/personal-sync-tools`. See the [sync module](src/sync/README.md) for storage invariants. Desktop discussion and continuity belong to [local-collab](../modules/local-collab/README.md).

## Team discussions

The desktop Host uses its active account token. Each request checks active Auth tenant membership, current IM role grants and the Billing TENANT seat. Reading requires `work.im.read`. Posting uses `work.im.post`. Management uses `work.im.share.manage`. A confirmed retained seat in a read-only plan can read existing history. Disabled tenants and revoked seats cannot access discussions.

A team catalog project opens with `POST /v1/im/rooms/ensure` using its tenant and project IDs. For a personal project, `POST /v1/im/shares` accepts `tenantId`, `localProjectId` and `title`. Its share ID is scoped to the verified publisher. Members can list these shares through `GET /v1/im/shares?tenantId=…`. An authorized manager can withdraw a share through `POST /v1/im/shares/revoke`. Room writes recheck the project and archive state inside their D1 transaction. Managers can retract a message or archive a discussion through `POST /v1/im/rooms/{roomId}/retract` or `archive`.

Discussion write bodies are read through the same streaming bound as sync batches: above 2 MiB they are refused with 413 `ITEM_TOO_LARGE` before being buffered. Errors return stable codes in `{"error":code}`; the desktop Host turns them into localized messages.

Under `/v1/im/rooms/{roomId}/`, use `bootstrap` to open, `changes?afterSequence=…` with `If-None-Match` to catch up, and `messages`, `threads`, `read` and `search` for discussion operations. Messages and topic creation use a stable client ID per author and room. A client advances its cursor only through the messages it has consumed.

## Team sync policy and memory

A team `PUT /v1/policy` requires an owner or administrator with a current seat and sync permission. Members with sync permission can still read the team's policy.

Team memory assigns each new row or update the next team revision in the same D1 write statement. A unique index backs the per-team cursor, including body-free withdrawal records. Apply `server/migrations/0005_team_memory_revision.sql` through the normal D1 migration flow.
