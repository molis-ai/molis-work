# S-unified-account-sensitive-operations

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-unified-account-sensitive-operations | Sensitive account operations accept only a temporary Host handle; a proof injected by the browser, a wrong origin, and an old handle used after sign-out or after signing in again are refused. Verification for binding, rebinding, unbinding and password change is fixed to the original session and the operation target, and credentials do not enter the action catalog. | `horizontal/account/src/authentication-management.ts`, `apps/local-host/src/account-auth-http.ts` | `tests/security-invariants-account-host.test.ts`「S-unified-account-sensitive-operations」 | `scripts/account-management.test.mjs` (WUA-17) |
