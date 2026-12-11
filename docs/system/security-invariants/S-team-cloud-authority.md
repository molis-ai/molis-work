# Team cloud policy and invocation authority

| Invariant | Refusal | Code | CI | Local verification |
| --- | --- | --- | --- | --- |
| S-team-cloud-authority | C-09 and C-11. A caller with the team `MEMBER` role cannot change the shared sync policy. Retiring the account blocks a cancellation request under that account. A page close under a current account can cancel only its dispatched invocation. | `server/src/sync/team.rs`, `apps/local-host/src/team-ai.ts`, `apps/local-host/src/team-cloud-request.ts` |  | `tests/team-cloud-request.test.ts`「only an invocation sent under the same account」 |

The [Worker policy regression](../../../server/tests/team-approvals.test.mjs) verifies the member refusal and preserves the stored policy.
