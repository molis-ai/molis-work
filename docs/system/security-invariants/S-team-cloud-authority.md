# Team cloud policy and invocation authority

| Invariant | Refusal | Code | CI | Local verification |
| --- | --- | --- | --- | --- |
| S-team-cloud-authority (C-09, C-11) | A team member cannot change the shared sync policy. Retiring the account blocks a cancellation request under that account. A page close under a current account can cancel only its dispatched invocation. | `server/src/sync/team.rs`, `apps/local-host/src/team-ai.ts`, `apps/local-host/src/team-cloud-request.ts` |  | `server/tests/team-approvals.test.mjs`「independent human votes」, `tests/team-cloud-request.test.ts`「only an invocation sent under the same account」 |
