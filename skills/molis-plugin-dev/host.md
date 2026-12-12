# Built-In Plugin Monorepo Wiring

- Every built-in directory plugin runs per partition (including Personal Space `projects/personal/`), declared in `src/registration.ts` (`registration` with exactly `manifest`, `create`, `package_name`, `factory_export`, plus a `workbench` export for its page entry, styles and key) with a `"molis-work"` block in `package.json`. Never add `runtime.scope: "home"` to a catalog plugin or create `<plugin>-native-plugin-http.ts` in `apps/local-host`.
- **No eager all-grants `requireGrant` startup loops (`P1-34`)**: Do not require every declared Manifest permission during `start()`; let `ActionService` / per-action checks enforce grants on demand so plugins stay usable under partial grants.
- **Platform services**: Register timed wakeups via `services.due.register` / `PluginDefinition.onDue` (legacy `services.scheduler.join` / `background.wakeups` are retired; missed runs while offline are not backfilled, D14). Network material reads via `services.materials` (`materials:fetch`) allow public web pages once consented while enforcing `C-04` private/intranet/metadata blocks (`#90`).
- **Budgets are the caller's (R2)**: a service request's own `timeout_ms` / `deadline_ms` / `max_*` wins; what it leaves out comes from the Manifest's optional `limits` (today `limits.public_feed_pull: { max_items, max_bytes, deadline_ms }`, positive integers); set in neither means no additional Work clock or cap. The external RSS protocol rejects deadlines under 1,000 ms and caps pulls at 60,000 ms and 20 materials. A full batch limited below the request is `partial` with `provider_limit_applied`. Retain those materials when `requirement_met` is true. The provider cannot currently return a continuation.
- After adding or changing plugin registrations, run `node scripts/generate-plugin-registry.mjs` (verified by `pnpm health:check`).
- Update `scripts/workspace-packages.mjs` and `scripts/package-owners.mjs --write` when adding a workspace package. Never hardcode plugin names or 1-of-20 hooks in platform packages.

### Opting into team collaboration

A plugin can declare `realtime: { rooms: true }` and open a room through `connectRealtimeRoom` in the SDK. The plugin defines its operation payloads, conflict handling and draft persistence. The Host supplies the tenant and participant identity. Close the handle with the view. Persist unsent edits locally if the editor must recover them after access is withdrawn.

Team actions use the same `services.model` port with the signed-in member's personal model. Forward the user's cancellation signal through the plugin request. Use the room's AI presence while work is active and clear it when cancellation starts, including when the provider takes longer to return.
