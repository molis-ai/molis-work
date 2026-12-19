# S-unified-account-billing

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-unified-account-billing | Work does not proxy the retired subscription, seat and entitlement interfaces. The account center uses only the verified Auth origin and passes no sign-in material. | `horizontal/account/src/management-actions.ts`, `apps/workbench/src/browser/account-tenants.ts` | `tests/security-invariants-account-host.test.ts`「S-unified-account-billing WUA-25」, `tests/security-invariants-account-host.test.ts`「S-unified-account-billing WUA-26」 | `scripts/account-tenants.test.mjs` |
