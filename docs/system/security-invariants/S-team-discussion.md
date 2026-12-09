# S-team-discussion

| ID | Invariant | Implementation | CI tests | Local tests |
| --- | --- | --- | --- | --- |
| S-team-discussion | Project discussions use the active Auth tenant membership and current IM grants. Billing must confirm the user's seat. A retained read-only seat can read history. Team catalog projects are visible within their tenant. Legacy shares keep their own project identifiers. Writes recheck the project and archive state in D1. Once membership or seat withdrawal is confirmed, the Host closes all affected room streams and clears that tenant's cached history and outbox. Unsharing one project preserves the author's unsent drafts for that project. | `server/src/im/access.rs`, `server/src/im/shares.rs`, `apps/local-host/src/cloud-im-client.ts` | `tests/security-invariants-team-discussion.test.ts`「a delayed submit after revocation cannot enqueue or send」「confirmed seat withdrawal closes streams」 | `server/tests/im.test.mjs` |

The Worker integration in `apps/sync-worker/im.test.mjs` also exercises live membership and D1 guards. The two-Home browser test in `examples/personal-sync-tools/desktop-im.test.mjs` checks token isolation and the revoked sidebar.
