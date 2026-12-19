# S-unified-account-tenants

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-unified-account-tenants | Tenant and platform management go only through fixed actions and central permissions; a forged actor, unknown or duplicate query parameters, a GET body, a missing idempotency key and a wrong origin are refused, and the local Home identity does not change. | `horizontal/account/src/management-actions.ts`, `apps/local-host/src/account-host.ts` | `tests/security-invariants-account-host.test.ts`「S-unified-account-tenants」 | `scripts/account-tenants.test.mjs` (WUA-20/22) |
