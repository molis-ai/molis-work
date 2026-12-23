# S-bundled-packages

| ID | Invariant (what is refused) | Code | Tests (run in CI) | Tests (local only) |
| --- | --- | --- | --- | --- |
| S-bundled-packages | Each package in the app's bundled folder must be a regular file whose file name matches the Manifest UUID. Listing packages only reads data. When the content changes after listing, the old digest cannot enter the install preview. After installation, the content confirmed earlier is read through the install record. | `apps/local-host/src/bundled-packages.ts`, `apps/local-host/src/plugin-install-service.ts` | `tests/security-invariants-bundled-packages.test.ts`「S-bundled-packages a bundled file changed after listing」「S-bundled-packages lists ordinary content packages」「Home and project retain the prior package across restart」「S-bundled-packages an uninstalled bundled UUID」 | |
