# S-team-discussion

| ID | Invariant | Implementation | CI tests | Local tests |
| --- | --- | --- | --- | --- |
| S-team-discussion | Only active team members can use an explicitly shared project. Disabled teams allow read access for owners and administrators. Each request authenticates the account and rechecks membership before the D1 operation. Writes also check the project share inside the D1 transaction. Auth revocation permits a previously admitted in-flight operation to finish. The Host keeps the bearer token out of the browser and clears cached history on access denial while preserving the author's own unsent text. | `server/src/im/access.rs`, `server/src/im/shares.rs`, `apps/local-host/src/cloud-im-client.ts` | `tests/security-invariants-team-discussion.test.ts`「a delayed submit after revocation cannot enqueue or send」 | — |

The Worker integration in `apps/sync-worker/im.test.mjs` also exercises live membership and D1 guards. The two-Home browser test in `examples/personal-sync-tools/desktop-im.test.mjs` checks token isolation and the revoked sidebar.
