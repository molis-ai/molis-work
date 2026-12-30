# Molis Work cloud server

The cloud endpoints for personal and team sync, team project access and lead handover, member-scoped team workbenches and departure archival, discussions, team memory and approval votes run in this Rust library. Sync uses D1 and R2. Team project access, workbenches, discussion rooms, memory publications and approval votes use D1. The [Worker entry](../apps/sync-worker/README.md) also routes authenticated realtime rooms and team inference.

## Development requirements

Keep D1 migrations in `migrations/`. Run formatting and WASM Clippy against `Cargo.toml`, then build and run the Worker integration tests in `examples/personal-sync-tools`. See the [sync module](src/sync/README.md) for storage invariants. Desktop discussion and continuity belong to [local-collab](../modules/local-collab/README.md).

## Team project access and workbenches

`/v1/team/projects` enforces per-project access roles (`viewer`, `editor`, `manager`, `lead`; deny wins), approved project plugin templates, lead handover and owner departure takeover/nomination, plus private viewer summaries that recheck live scope and lead consent before delivery (`src/sync/projects.rs`, `src/sync/team_assets.rs`, `src/sync/project-sharing.js`; see [S-team-project-access](../docs/system/security-invariants/S-team-project-access.md)). Team membership alone grants no project write authority, and removing a member or revoking a seat invalidates pending invitations and transfers.

`/v1/team/workbench` isolates each member's saved team work products by `(team, user, membership, workbench_epoch)`, counts work product bytes toward team storage quota, requires an atomic fail-closed audit before a current team owner can inspect another member's desk read-only, automatically archives received work products once upon verified member departure (excluding private conversations, unsent inputs, credentials and personal memories), and invalidates pending offers on owner rotation or seat change (`src/sync/workbench.rs`, `src/sync/workbench.js`; see [S-team-workbench-ownership](../docs/system/security-invariants/S-team-workbench-ownership.md)).

## Team discussions

The desktop Host uses its active account token. Every discussion request checks the current user through Auth v1 and checks team membership before accessing the room. Active members can read and write explicitly shared projects. A disabled team's owners and administrators can read existing discussions.

Publish a project with `POST /v1/im/shares` using `tenantId`, `localProjectId` and `title`. The response's project ID is scoped to the verified publisher. Team members discover projects through `GET /v1/im/shares?tenantId=…` and open a room with `POST /v1/im/rooms/ensure`. Only the publisher can withdraw the share through `POST /v1/im/shares/revoke`. Every write's own D1 transaction checks that the project is still shared and that the author is still a member: all entry points share `team_revocations` keyed by trusted space, user and scope. Auth and Billing supply live permissions. A D1 batch rejects stale permits, including after re-admission.

A project in a team catalog can open its own room using the same room endpoint and its catalog project ID. The room retains that catalog as its owner. Admission checks current Auth membership and the Billing seat. Opening an existing room requires `work.im.read`. Creating a room also requires `work.im.post` and a writable team. The existing D1 guard checks that the catalog project remains active when a write commits.

## Team memory and approval votes

`/v1/team-memory` returns the tenant's published plain text and body-free withdrawals. An author can withdraw their own publication during plan read-only status while retaining a seat. The unique per-tenant revision index is part of the first D1 baseline for team memory.

`POST /v1/team/approvals/vote` uses an interactive Auth product session, a current tenant grant and an active catalog project. The tenant, project, review version and verified user identify one vote. Repeating it is idempotent, and changing a recorded vote returns a conflict.

Discussion write bodies are read through the same streaming bound as sync batches: above 2 MiB they are refused with 413 `ITEM_TOO_LARGE` before being buffered. Both APIs return failures through `src/http.rs` as an HTTP status and a stable code in `{"error":code}`. The desktop Host presents the message in the current language.

Under `/v1/im/rooms/{roomId}/`, use `bootstrap` to open, `changes?afterSequence=…` with `If-None-Match` to catch up, and `messages`, `threads`, `read` and `search` for discussion operations. `bootstrap` carries the newest 100 topics; `nextThread`, null when there are no more, goes back as `GET threads?before=…` for the older ones. `messages` and `search` read newest first a page at a time (`limit`, at most 100 a page) and continue from `beforeSequence`; `search` names where the next page starts as `nextBeforeSequence`, null on the last page. Messages and topic creation use a stable client ID per author and room. A client advances its cursor only through the messages it has consumed.

### Live collaboration

The Host supplies the installed plugin UUID, actual project and opaque room key. The Worker checks the authenticated space's live catalog and derives the routing identity. Retiring a project or removing a plugin changes its room epoch in the catalog transaction. A restored project needs a fresh connection. A rename preserves that epoch.

The room Durable Object orders work, holds sockets and emits change hints. Only D1 stores operations and their replay bodies. The same batch checks membership, capabilities and room epoch, then assigns the sequence, deduplicates the operation and commits the payload. The 2 MiB frame envelope is unchanged. Frames can be compressed, and 256 KiB binary parts avoid one oversized row. Replay reads at most 16 operations per page and checks the recipient again before delivery. These records are separate from replicated catalog quota accounting.

### Managed inference

The invocation object binds the verified actor, original access versions and input digest to the request. D1 commits the result manifest, metering segments and all answer parts with the same access guard as room operations. The object holds only the control state for replay, expiry, cancellation and Billing reconciliation by reference. Failed and expired answers are removed. A completed request ID cannot trigger another paid run. After the answer is stored the member's access is asked for again: a refusal discards it, while an expired token, a rate limit or an authority that cannot answer only withholds it from that response, and a replay reads it once the check passes. An answer cut at the output limit carries `truncated: true`; a blank one fails without a charge.

Every `/v1/ai/*` call passes the same rate limiter as the other endpoints, by address and then by account. A team chat first passes the access check of `/v1/team/ai/*` (live identity, role policy, active seat). A chat body is at most 16 MiB (`CHAT_BODY_BYTES`). Once a receipt is stored, an answer reaches the person even when Billing does not confirm the closing; the guard's alarm finishes it from the receipt.
