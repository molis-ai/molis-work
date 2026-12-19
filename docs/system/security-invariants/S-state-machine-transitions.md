# S-state-machine-transitions

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-state-machine-transitions | The SDK refuses transitions from an unknown state or a terminal state, missing rules, and stale compare-and-swaps. It rechecks the call's grant before writing, and a refused call triggers no write. States and write ports belong to their own owners. | `packages/plugin-sdk/src/state-machine.ts`, `packages/plugin-sdk/src/state-machine-declaration.ts` | `tests/security-invariants-state-machine-declarations.test.ts`「definitions check edges」「state changes keep CAS and the caller's authority」 | — |
