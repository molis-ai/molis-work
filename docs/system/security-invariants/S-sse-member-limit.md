# S-sse-member-limit

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-sse-member-limit | D0027: each authenticated member has at most eight project/group-chat SSE connections on the same Server instance. Going over the limit is refused with a structured 429 before the response headers are written, and takes no new slot. Member identity comes only from the Session, never from request parameters; access is verified first and rechecked continuously; close, error, client cancel and grant loss release the slot, exactly once, without affecting another member | `modules/local-collab/src/events.ts` (`ServerEvents.open`); `modules/local-collab/src/http.ts` (its SSE entry point) | `tests/cross-device-http.test.ts`「IM SSE checks membership and server shutdown closes streams」 | — |
