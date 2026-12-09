# Built-In Plugin Monorepo Wiring

- Every built-in directory plugin runs per partition (including Personal Space `projects/personal/`), declared in `src/registration.ts` (`registration` + `project_runtime`) with a `"molis-work"` block in `package.json`. Never add `runtime.scope: "home"` to a catalog plugin or create `<plugin>-native-plugin-http.ts` in `apps/local-host`.
- **No eager all-grants `requireGrant` startup loops (`P1-34`)**: Do not require every declared Manifest permission during `start()`; let `ActionService` / per-action checks enforce grants on demand so plugins stay usable under partial grants.
- **Platform services**: Register timed wakeups via `services.due.register` / `PluginDefinition.onDue` (legacy `services.scheduler.join` / `background.wakeups` are retired; missed runs while offline are not backfilled, D14). Network material reads via `services.materials` (`materials:fetch`) allow public web pages once consented while enforcing `C-04` private/intranet/metadata blocks (`#90`).
- After adding or changing plugin registrations, run `node scripts/generate-plugin-registry.mjs` (verified by `pnpm health:check`).
- Update `scripts/workspace-packages.mjs` and `scripts/package-owners.mjs --write` when adding a workspace package. Never hardcode plugin names or 1-of-20 hooks in platform packages.
