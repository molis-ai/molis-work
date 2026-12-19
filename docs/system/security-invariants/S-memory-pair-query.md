# S-memory-pair-query

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-memory-pair-query | A read-only pair query must not treat a formal memory that is temporarily disabled, expired or unreadable as a pair the person has already handled; failures and cancels write no decision. Only an explicit resolvePair, and the original cleanup after an accepted forget, change a decision or clear a pair. | `horizontal/memory/src/service.ts` (`pairs`, `resolvePair`), `horizontal/memory/src/storage/memory-ledger-retention.ts` | `tests/security-invariants-memory-pair-queries.test.ts`「QEA-58 · read-only pair queries」「QEA-59 · failed and cancelled」: real HTTP writes and background formation, read-only grants, SDK/ledger, re-enabling and recall, failure and cancel, and deletion cleanup | |
