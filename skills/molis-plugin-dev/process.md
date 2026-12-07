# Delivery: Eight Steps Every Plugin Follows

Hand-written plugins and Studio-authored plugins follow the same delivery progression; only who executes each step differs. Omit unnecessary paperwork, never the judgment behind a step.

| Step | Work | Done when |
| --- | --- | --- |
| 1. Understand the request | Answer the four questions from [SKILL.md](SKILL.md): what object, what moment, what happens on click, and who else calls it. | All four are clear; ask at most one clarifying round on implementation-changing gaps (never bikeshed styling or dummy copy). |
| 2. Compare approaches | Consider 2–3 meaningfully different structures or flows with clear tradeoffs. | Each states who it serves best and what it gives up. |
| 3. Specify | Define capabilities, inputs/outputs, data model, UI views, and acceptance scenarios. | Spec is self-consistent, works from empty data, and every action has a clear entry point. |
| 4. Choose platform integrations & primitives | Pick Opt-In Manifest scenarios (`S01..S22`), platform services, and `mw-*` primitives from `/__ui/catalog`. | Uses public contracts only; no hard-coded private hooks. |
| 5. Implement | Write Manifest (`plugin_uuid`), partition DB schema (`databases.partition`), action handlers, routes, `srcdoc` browser client, and 3-locale packs. | Every declared view, route, and action is wired and compiles cleanly. |
| 6. Verify | Run isolated unit tests (`createIsolatedPluginHarness`), type checks, `molis-work plugin pack` / build advisories, and sandbox execution. | All security floors (`C-01..C-12`) and tests pass; advisories reviewed. |
| 7. Accept in browser | Walk through empty state, main flow, error preservation, narrow pane, dark mode, and reset/re-run. | Live browser interaction matches user expectations. |
| 8. Publish & replace | Package and install by unique `plugin_uuid` (no plugin version, no runtime signing); long-lived grants persist across uninstall/reinstall. | Replacement with changed bytes prompts confirmation once; breaking DB change ships under a new UUID. |

If an object has multi-actor durable state, define legal transitions after confirming capabilities and ownership ([state-machine.md](state-machine.md)).

## First-Party vs Plugin Studio

| Step | Hand-written / Built-in | Plugin Studio (Coding Agent) |
| --- | --- | --- |
| 1–4 | Author writes `specs/{slug}/spec.md` and selects [UI](ui.md) + [capabilities](capabilities.md). | Coding Agent clarifies scope in conversation and reads user-configured **Advanced Settings** (`platformIntegration`, design, testing) injected as soft guidance. |
| 5 | Implement Manifest, partition DB, actions, client bundle, and Host registration. | Coding Agent edits real TypeScript/Manifest/locale files in the draft folder using workspace tools. |
| 6 | Run T0/T1 isolated tests (`createIsolatedPluginHarness`), type checks, and `plugin pack`. | Run `plugin_builder.build` + `plugin_builder.sandbox.test` / `sandbox.preview` inside the Isolated Test Sandbox (temporary partition DB + `ExtensionHost` + isolated `srcdoc` preview). Advisories never block install. |
| 7 | Click through the main flow in a browser. | Interactive live preview at `/studio-sandbox/<build_uuid>` (`sandbox="allow-scripts allow-forms"`, writes isolated to sandbox DB only). |
| 8 | Publish / register by unique UUID. | One-click Studio **Install plugin** (`plugin_builder.package` → workbench 1-step install sheet → trusted confirmation). |

## What Counts as Verified

- **Physical test isolation & T0/T1 discipline (Decision 85)**: Single-plugin unit tests default to `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` (zero unrelated built-in plugins mounted; throws `ISOLATED_HOST_CROSS_PLUGIN_DENIED` on accidental cross-plugin calls) and forbid cross-plugin, total-count, hard-coded copy, or private-DOM assertions. Under the Boy Scout rule, migrate heavy legacy full-host unit tests to `createIsolatedPluginHarness` when editing a plugin; never weaken or remove `C-01..C-12` refusal or public contract assertions, and list any edited/removed brittle tests in the PR body. Use **T0** during coding (`pnpm --filter <pkg> run build` + single-file `node --test`, 2–10 s) and **T1** once before review (`pnpm build`, `node scripts/affected-tests.mjs --run`, `pnpm health:check`, `pnpm boundary:check`, `pnpm secrets:check`); routine plugin PRs never run `full-suite`. See [authoring.md](authoring.md#testing) and [PARALLEL-DEVELOPMENT.md](../../docs/system/PARALLEL-DEVELOPMENT.md).
- **Periodic efficiency check (`pnpm dev:efficiency`)**: Run `--hours 4` mid-session to catch workflow waste early (`TEST_SPAM`, `BUILD_SPAM`, `CI_POLL_LOOP`, `GIT_CHURN`, `COORD_SPAM`, `NON_DEV_RATIO_HIGH > 40%`), `--hours 24` at T1 handoff, and `--hours 168` at stage gates.
- Unit tests alone do not prove visible UI changes — click through the main path in a real browser and report what was run, what passed, and what was not verified.
