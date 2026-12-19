# S-automation-recommendations

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-automation-recommendations | The scan reads only the approved folders of the person's current project and fixed configuration paths; content outside the read scope, symbolic links, folders being revoked and other projects are all refused. Suggestion text cannot install, run or write to the workspace; a cross-project saved reference or an old preference revision writes no report or setting. | `apps/local-host/src/automation-recommender/scan.ts`, `apps/local-host/src/automation-recommendations.ts`, `apps/local-host/src/automation-project.ts`, `apps/local-host/src/automation-recommendations-http.ts` | `tests/security-invariants-automation-recommender.test.ts`「AUT-01–05」「AUT-01/05」「AUT-02–07」 | — |
