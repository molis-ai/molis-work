# S-state-machine-declarations

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-state-machine-declarations | A Manifest's state machine entries accept only IDs within the plugin's own namespace, versions, state families, initial states and terminal states. Validation refuses IDs belonging to another plugin or the platform, entries over limits, unknown fields, invalid families and invalid references. Validation only reads the manifest, and a state declaration grants no permission. | `packages/plugin-sdk/src/state-machine-declaration.ts`, `packages/plugin-sdk/src/manifest.ts`, `tooling/plugin-cli/src/validate.ts` | `tests/security-invariants-state-machine-declarations.test.ts`「untrusted declarations reject wrong identity」「pack reads and reports metadata without executing the entrypoint」 | — |
