# Molis Work cloud server

The cloud endpoints for personal sync (`src/sync`) and team discussions (`src/im`) both run in this Rust library. Sync uses D1 and R2. Discussion rooms, topics, messages and read positions live in D1. The Cloudflare Worker registers the fetch and scheduled event handlers in [apps/sync-worker](../apps/sync-worker/README.md).

## Development requirements

Keep D1 migrations in `migrations/`. Run formatting and WASM Clippy against `Cargo.toml`, then build and run the Worker integration tests in `examples/personal-sync-tools`. See the [sync module](src/sync/README.md) for storage invariants. Desktop discussion and continuity belong to [local-collab](../modules/local-collab/README.md).

## Team discussions

The desktop Host uses its active account token. Every discussion request checks the current user through Auth v1 and checks team membership before accessing the room. Active members can read and write explicitly shared projects. A disabled team's owners and administrators can read existing discussions.

Publish a project with `POST /v1/im/shares` using `tenantId`, `localProjectId` and `title`. The response's project ID is scoped to the verified publisher. Team members discover projects through `GET /v1/im/shares?tenantId=…` and open a room with `POST /v1/im/rooms/ensure`. Only the publisher can withdraw the share through `POST /v1/im/shares/revoke`. Every write's own D1 transaction checks that the project is still shared and that the author is still a member: the Worker counts each refusal Auth gives an account for a team (`im_member_denials`), and a write commits only while that count is what it was before its own membership check began.

Discussion write bodies are read through the same streaming bound as sync batches: above 2 MiB they are refused with 413 `ITEM_TOO_LARGE` before being buffered. Both APIs return failures through `src/http.rs` as an HTTP status and a stable code in `{"error":code}`. The desktop Host presents the message in the current language.

Under `/v1/im/rooms/{roomId}/`, use `bootstrap` to open, `changes?afterSequence=…` with `If-None-Match` to catch up, and `messages`, `threads`, `read` and `search` for discussion operations. `messages` and `search` read newest first a page at a time (`limit`, at most 100 a page) and continue from `beforeSequence`; `search` names where the next page starts as `nextBeforeSequence`, null on the last page. Messages and topic creation use a stable client ID per author and room. A client advances its cursor only through the messages it has consumed.
