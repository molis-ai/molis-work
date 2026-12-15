# Built-In Plugin Monorepo Wiring

- The build reads `./registration` from each workspace plugin package. Each entry has a Manifest, a factory, its export name and the package name. A package with several plugins exports an array of entries. Each UUID gets its own worker entry. The Host reads the built catalog without loading plugin code.
- A page plugin under `plugins/native` exports `registration` and `workbench` in `src/registration.ts` and declares the registration in its package.json `molis-work` block. Keep page resources in `workbench`. For services, supply [declarations and worker implementations](integrations.md) in the plugin.
- **No eager all-grants `requireGrant` startup loops (`P1-34`)**: Do not require every declared Manifest permission during `start()`; let `ActionService` / per-action checks enforce grants on demand so plugins stay usable under partial grants.
- **Platform services**: Register timed wakeups via `services.due.register` / `PluginDefinition.onDue` (legacy `services.scheduler.join` / `background.wakeups` are retired; missed runs while offline are not backfilled, D14). Network material reads via `services.materials` (`materials:fetch`) allow public web pages once consented while enforcing `C-04` private/intranet/metadata blocks (`#90`).
- **Budgets are the caller's (R2)**. Request fields override the caller's Manifest defaults in `limits.source_pull` (`max_items`, `max_bytes`, `deadline_ms`, all positive integers). The Host applies the provider's declared ceilings and the `C-*` / `L5` safeguards. A provider that omits items reports `partial`. Keep usable materials when `requirement_met` is true.
- Use the Manifest UUID for surface keys, side views, deep links, settings, board keys and plugin asset URLs. Scope CSS to the plugin’s own classes or data attributes. Render the view title or plugin name in the UI.
- Omit unused startup declarations (e.g., pages, subscriptions, partition DB, sync, overview, background work) so idle plugins load lazily on first use.
- After adding or changing registrations under `plugins/native`, run `node scripts/generate-plugin-registry.mjs` (verified by `pnpm health:check`).
- Update `scripts/workspace-packages.mjs` and `scripts/package-owners.mjs --write` when adding a workspace package. Never hardcode plugin names or 1-of-20 hooks in platform packages.

Workbench maintainers assemble platform and plugin tabs with `SideTab` and `pluginSideTab` in `apps/workbench/src/side-panel.ts`. Install `FRAME_VISIBILITY_RELAY_SCRIPT` from `packages/ui-host/src/client-lifecycle.ts` in every document that hosts same-origin child frames, including intermediate documents (see `apps/workbench/src/scripts/client/initialization.ts`). It sends `molis:frame-visible` on load and visibility changes. Isolated `srcdoc` frames keep receiving state through the port in `apps/workbench/src/browser/plugin-frame/{parent,child}.ts`.

### Opting into team collaboration

A plugin can declare `realtime: { rooms: true }` and open a room through `connectRealtimeRoom` in the SDK. The plugin defines its operation payloads, conflict handling and draft persistence. The Host supplies the tenant and participant identity. Close the handle with the view. Persist unsent edits locally if the editor must recover them after access is withdrawn.

Team actions use the same `services.model` port with the signed-in member's personal model. Forward the user's cancellation signal through the plugin request. Use the room's AI presence while work is active and clear it when cancellation starts, including when the provider takes longer to return.

Pending operations, receipts, person-authored input provenance, and read-only previews in team rooms follow the [realtime room contract](../../docs/platform/PLUGIN-DEVELOPMENT.md).
