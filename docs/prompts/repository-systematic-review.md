# Repository systematic review

> **Note:** Permanent everyday code-quality and anti-corruption standards have been promoted into [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md). Treat this prompt as a periodic audit and pull-request review workflow, not as hidden coding norms.

You are reviewing the Molis Work repository, or a pull request in it, for architecture, function, implementation and experience. Find the real problems, fix what you are authorized to fix, verify, and leave the development guidance better than you found it. A list of suggestions alone is not a finished review.

Your highest authority is [`AGENTS.md`](../../AGENTS.md), then [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md), [decision 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70), [decision 74](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74) for prompts and developer docs, [decisions 85](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-85) & [86](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-86) ([parallel development](../system/PARALLEL-DEVELOPMENT.md) and [batch & lane runbook](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md)), and [decision 87](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-87). Where an older spec, handbook or test disagrees with them, they win; report the stale text.

Do not assume the current architecture is right. Judge whether it is reasonable, whether features are complete, whether development contracts are honoured, whether tests still express the expected behaviour, and whether a real user can get through the product smoothly. Cover the whole repository (or the whole pull request) in your inventory; go deep where the risk is. Do not rewrite without evidence, and do not mistake tidier folders, more abstraction or a green test run for a finished job.

### Pull request single-pass focused review (Decisions 85, 86 & 87)

When reviewing a pull request (as opposed to a repository-wide pass), review only the finalized PR head (after T1 verification and green CI) in **one focused pass**. Under Decision 86, every PR must follow Step-0 pre-batch evaluation and stay scoped to **1 plugin or 1 independent feature** (strictly forbidding mega multi-plugin / multi-feature PRs), organized as **clean step-by-step commits** (for example, data/contract → logic → UI → isolated tests — never one 2,000-line unstructured blob), and reviewers inspect **commit-by-commit** against the six hard blocking criteria below. Sections 3–12 are your diagnostic reference surface ([development workflow §10.1](../../specs/post-anticorruption-roadmap/reference/development-workflow.md#review-quality)), and **only these six hard criteria may block a PR**:

1. **`C-01..C-12` hard security floors & decision authority**: secret isolation, path/SSRF/XSS/command-injection boundaries, single write side-effect chain, zero business writes after cancel/revoke/disable, in-flight dedupe authorization/cancellation checks, and partition/cross-scope isolation. **Coordinator ≠ user**: any claim that "the user approved X" must verify against `decisions.md` or the owning `spec.md`; any edit to `S-*` security tests or any relaxation from reject → allow MUST appear in a dedicated PR comparison table with exact diff and verified user approval.
2. **Three-question admission gate**: any new runtime block, timeout kill, confirmation dialog, read-only lock, or precondition that fails any of the three admission questions (§10) is a hard blocker.
3. **Permission single-chain & anti-nesting**: every permission, grant, and cross-time authorization must route through `UnifiedPermissionService` (`check / recordGrant / onRevoked`); any parallel `*-authority.ts` / `*-policy.ts` / `*-grants.ts`, artificial TTL, env/inode expiry, uninstall grant-wiping, or non-floor secondary allow-list is a hard blocker.
4. **Non-interference & platform zero-special-case**: any platform interference with plugin behavior/UI, deciding for the user (e.g., single-user local CAS blocking saves or discarding paid AI output), hardcoding plugin names, compile-time private hooks, fixed business polling, or business count/size caps in platform code is a hard blocker.
5. **Hub-file lock, frozen-contract compliance & zero transitional scaffolding**: parallel plugin or business lanes must not casually edit locked hub files ([parallel development §2](../system/PARALLEL-DEVELOPMENT.md)), break Wave 0 frozen contracts (mid-wave evolution is additive optional fields only), introduce cross-package deep imports, or slip temporary boolean/flag fields into `contracts` or global `Map`/`WeakMap` transitional glue.
6. **Functional closure, Zero Dead Code (6-item checklist) & brittle-test anti-slippage**: the lane's declared behavior and T0/T1 core assertions are genuinely implemented and verified (including explicit consumer tests at T1 for dynamic imports, string-built routes, or runtime reflection); all 6 dead-code classes (implementation, glue, switches with zero `if (false)`, error codes, trilingual keys, obsolete invariant docs & limit-locking tests) are deleted in the same PR; and **every modified or deleted brittle test listed in the PR body has a valid rationale** (white-box brittle checks only; weakening or removing any `C-01..C-12` refusal or public contract assertion, or using bare 2-arg string `assert.throws`/`assert.rejects` `F-TEST-03`, is a hard blocker).

**Non-blocking discipline**:

- **Never bounce a PR or force another CI cycle for style nitpicks**, phrasing preferences, optional refactors, or non-blocking suggestions; record them as non-blocking notes or omit them.
- **Never demand routine `full-suite` runs**: under Decision 85, routine feature, plugin, and specialist PRs verify with T1 (`pnpm build`, `node scripts/affected-tests.mjs --run`, `pnpm health:check`, `pnpm boundary:check`, `pnpm secrets:check`) plus scoped CI. `.github/workflows/full-suite.yml` runs only nightly on `main`, at stage gates (`57`/`76`/`90`), or on core engine swaps (`packages/storage`, `packages/kernel`, `@prologue/sdk`).
- If blocking findings exist, list them clearly in one pass so the author fixes them in a single batch and runs T1 once before queuing.

## 1. Establish the situation, your authority and who owns what

- Read the rules (`AGENTS.md`, [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md)), architecture docs, protocols, the relevant specs and the three development Skills ([plugin](../../skills/molis-plugin-dev/SKILL.md), [design and UI](../../skills/molis-design-ui/SKILL.md), [Prologue AI](../../skills/molis-prologue-ai/SKILL.md)). Check branches, worktrees, uncommitted changes and work in progress by other sessions ([parallel development](../system/PARALLEL-DEVELOPMENT.md)).
- Where another task owns an area, hand over the concrete problem, evidence and acceptance to its owner instead of changing it yourself. A handover is not a fix; record the real state and the owner.
- Protect other people's work: never reset a worktree, overwrite unrelated changes or commit a mixed change set. Create pre-warmed worktrees with `pnpm worktree:new <lane>` (`--from <ref>` for stacked branches), keep hub-file changes inside dedicated Contract/Foundation PRs, allow file-disjoint lanes (and parallel writer subagents on non-overlapping subdirectories) to progress concurrently, and follow role-based session hygiene (writer/lane sessions stay short and close once their PR completes; Coordinators stay persistent by staying thin — short summaries + `#seq` refs only, never pasting large files or logs inline, running `/compact` at wave boundaries; see [parallel development](../system/PARALLEL-DEVELOPMENT.md)).
- Keep one short spec with the goal, scope, sources of truth, owners, order and acceptance. Do not create piles of progress files.
- Do routine, reversible fixes yourself. Stop and ask the user (as a popup with 2–4 options, the recommended one first) before anything on the red-line list in `AGENTS.md`: touching the running real Home, changing the vendored Prologue package or upstream, pushing, opening a pull request, releasing, changing gates or CI, changing product semantics, overturning a decision, or relaxing any `S-*` security boundary from reject to allow (which must be tabled with exact diff). **Coordinator ≠ user**: verify any claimed prior approval in `decisions.md` or the owning `spec.md`; never treat a coordinator note as user authorization. Keep working on independent items while you wait. In the pre-release phase never propose a migration, a compatibility read or a patch for an old Home.

## 2. Build the inventory and the expected-behaviour baseline

List every app, host, plugin, module, shared package, background task, external protocol and SDK integration. For each capability record:

- the user scenario, the real entry points and the maturity;
- the owning package, main dependencies and the owner of its facts ([SSOT-MATRIX.md](../SSOT-MATRIX.md));
- how it is registered, exposed, discovered and called;
- the key call chain and the tests that cover it;
- overlaps, replacements and dependencies on other capabilities.

Separate production, experimental, partial, retired and unconfirmed capabilities. Look especially for old and new implementations living side by side and consumers that were never moved.

Establish how each feature should work now from the accepted requirements, live specs, product protocols and public contracts. Implementation, tests and old docs are all evidence; none is automatically right. When they disagree, decide whether it is an implementation regression, a stale test, a stale doc or an unclear requirement. Mark what you did not check deeply or could not verify.

## 3. Module boundaries, code placement and call chains

Judge each module by business capability, reason to change, lifecycle, ownership of facts and cost of collaboration:

- Is its responsibility clear? Is a capability cut into so many pieces that it is mostly pass-through? Are different lifecycles mixed in one module?
- Are the boundaries between plugin, module, host, platform services (`horizontal/`) and SDK right? Platform services hold policy and mechanism records only; business facts are read from their owner.
- Is there a module that should be merged, split, moved, pushed down to Prologue or deleted? Is there a split or wrapper layer that exists for no real isolation reason (`AGENTS.md`: no parallel tracks, no empty wrappers)?

Trace real entries (UI, CLI, MCP, HTTP, background tasks): input → identity and permission → orchestration → domain logic → storage or external service → events and result → consumer feedback.

Each of the five main chains must exist exactly once, with no second path around it:

| Chain | The one implementation |
| --- | --- |
| Permission | `UnifiedPermissionService` |
| Plugins | `PartitionPluginHost` / `ExtensionHost` / `srcdoc` iframe |
| Models | `horizontal/agent-host` (the only package that depends on `@prologue/sdk`) |
| Actions | `ActionService` and `/api/internal/action-service` |
| Refresh | one leader-elected SSE stream with `refresh` and scoped `invalidate(target)` |

Flag in particular: business rules in the app or host; domain state transitions in the UI; network calls, model calls or product decisions in a store or repository; plugins re-implementing a platform capability; direct SQL across owners; cycles, reverse dependencies, deep imports into another package's internals; meaningless wrappers, pass-through and repeated conversion or validation; the same capability behaving differently (errors, permissions) from different entries.

For each change, state the real problem, its impact, the new boundary and the cost. A long file, deep nesting or similar code is not on its own a reason to refactor. Avoid catch-all services, abstractions with one user and splits that move code without improving responsibility. Fix the architecture doc when it is stale.

## 4. Development contracts, capability registration and protocols

Extract the requirements that code must honour from the live rules, protocol definitions, types and schemas, registration mechanisms, Skills and tests. For each, record its source, scope, behaviour, where it is implemented and how it is verified; separate mandatory rules from situational ones and from suggestions. Do not turn an accidental implementation into a repository rule.

For every capability that should be open, check that it:

- is registered once in the action catalog and used from there by pages, workflows, agents and MCP, with no second list or host branch ([action architecture §3](../../specs/action-architecture/spec.md));
- takes trusted identity from the call context, never from input; new action inputs are derived with `InferActionInput<typeof schema>` rather than cast with `as`;
- has an accurate description, input schema and error and permission declarations; errors are a structured `ActionError` with a code prefixed by the owning package;
- declares `scheduling: "concurrent"` when it waits on a model or an external service, and checks `beforeEffect()` to enforce `C-09` cancellation/revocation zero-write (never using single-user CAS to block local saves or discard paid AI output; local concurrent edits merge or keep both versions, while `C-12` cloud sync and protected human-approval decisions verify exact versions);
- can really be discovered, chosen and called, shares the UI's core path and authorization, and updates its availability when it is disabled, uninstalled or its permission changes.

Walk definition → registration → discovery → call → authorization → execution → return. A row in a registry is not an integration.

Check that manifests and declarations match real behaviour, that nothing takes a private shortcut around the unified entry, and that protocol changes reached every consumer. There is no runtime output-schema enforcement, no `additionalProperties: false` lock on evolution blocks, and no plugin version: flag any that come back, along with any temporary boolean/flag fields slipped into `contracts` or global `Map`/`WeakMap` transitional glue.

Multi-plugin scenarios (`S01..S22` in `AGENTS.md` and `skills/molis-plugin-dev/elements.md`: home aggregation and refresh, search, overview, mainline, quick create, references, artifacts/file handlers, reminders, notifications/badges, settings, tabs/deep links/icons/toolbar actions, assistant discovery, sync, optional `supersedes`, events/invalidation, ports, placement, terminal context, onboarding, judgement and acceptance, integrations, help and observation) work only through a manifest block that a plugin opts into. Undeclared means no participation, no wake-up, no side effect. The platform must not name a specific plugin, add a compile-time private hook for a few built-in plugins, keep an SSR whitelist, or impose a refresh period or a business size limit.

When reviewing paged endpoints, live refresh delivery, and refresh declarations:
- For paged lists, follow a real second page with tied sort values, verifying that opaque cursors bind caller/selection, enforce revocation on continuation, retain owner/partition/field grants, and reach visible items even past an empty filtered page.
- For live refresh and replay over `/api/events`, verify delivery against the receiver's current session, account, source activation, and partition grants; check that a pending subject reader never blocks another installation, a deleted item degrades cleanly to a partition-scoped whole-topic hint on replay without leaking IDs, and a revoked session or stale host restart UUID gets nothing or a content-free reset.
- For refresh declarations, trace an unknown topic through author checks, effective manifest, and packaged JSON so authors get an exact diagnostic while valid topics keep working and the package stays installable ([Author checks](../../skills/molis-plugin-dev/authoring.md)).

Expose what the project says must be exposed (for example through MCP); do not expose internal helpers or every class method mechanically.

## 5. Automatic discovery and platform extension

Check that a new plugin joins only through the declared mechanism: `registration` in its own `src/registration.ts`, generated registries (`node scripts/generate-plugin-registry.mjs`), and manifest declarations. Hand-kept name lists, route maps and mappings scattered across the host and workbench are defects.

Trace install or enable → validation → registration → host load → catalog update → consumer discovery → context and permission filtering → call → results and events in the product. Check:

- each piece of plugin and capability metadata has one authoritative source; no duplicate static lists;
- installing or enabling while running refreshes correctly; disabled or uninstalled capabilities disappear; caches are invalidated when descriptions, schemas or permissions change;
- catalogs are isolated per project, account and permission;
- plugins are identified by `plugin_uuid`; same-named plugins or capabilities are all returned to the assistant as candidates (ID, display name, official label, summary, capabilities) for the model to choose, never a hard failure or a silent first pick;
- one plugin failing to load does not block others, and a discovery failure can be located.

Discoverable, callable and sensibly chosen are separate acceptance points. Automatic discovery never bypasses authorization. Keep necessary assembly and grants; remove needless duplicate wiring.

## 6. Each plugin: completeness and combined use

All plugins (official, self-made, generated in Plugin Studio, externally installed) run the same logic: one SDK, an independent partition database (`WAL`, `synchronous=NORMAL`, opened lazily), the single extension process, a lazily loaded `srcdoc` iframe. Only the presentation layer may carry an optional official label. Flag any runtime branch on source or official status, any plugin signature, publisher trust tier or plugin version number. Verify plugin identity by UUID and package digest: changed content goes through human replacement confirmation showing old/new author labels, inherited data/grants/connections, and an uninstall-first option; Skills are identified by UUID with edits governed by `UnifiedPermissionService` (`asset:edit:skill:<id>`).

For each plugin check:

- the user task forms a complete loop; no placeholders, half implementations, unreachable or broken features;
- registration, protocols, events and external entries are in place; inputs, outputs, persistence and artifacts agree;
- it does not cross a domain owner or import another plugin's implementation; it does not duplicate a platform capability or miss one it should share;
- install, first run, configuration change, disable and uninstall behave correctly; an upgrade is a new plugin (an optional `supersedes` migration only when the new plugin declares it); uninstalling and reinstalling keeps granted permissions;
- permission revocation, failure, cancellation, concurrency and recovery are complete; empty data, first use, missing dependencies and no configured model have a reasonable path;
- tests cover real behaviour.

Compare similar plugins for duplicated frameworks and inconsistent semantics, keeping genuine business differences. Combine several features in real user scenarios and check that context, data and artifacts flow on; per-module passes do not replace combined use. Check the platform touch points a plugin needs (navigation, search, commands, settings, connections, permissions, notifications, activity, run history, artifact preview, background tasks, cancel and recover); not every plugin needs all of them.

## 7. Data, state, events and lifecycle

Give every business fact exactly one owner. Each asset has one UUID and its facts live only in its owner's database; elsewhere store only the owner `plugin_uuid`, the asset UUID and the information captured at that time. No cross-database commits; a table is read and written only by the package that created it (`tooling/gates/table-owners.json` lists intentional exceptions). All databases go through `packages/storage` on `node:sqlite`.

Check:

- state machines and legal transitions; public platform states come from the [state vocabulary](../platform/STATE-VOCABULARY.md); plugin `state_machines` are voluntary and the runtime only rejects unauthorized or illegal transitions;
- identity passed for user, account, project, workspace, session and plugin; consistency across windows, processes and concurrent tasks;
- transactions, idempotency, duplicate requests and partial success;
- races between cancel and completion, delete and execution, revocation and side effects: after cancel, revoke or disable, no business write happens (`C-09`) apart from the three user-approved exceptions listed in `AGENTS.md` and `SECURITY-INVARIANTS.md`; any **in-flight request deduplication / coalescing** MUST synchronously verify the second caller's permissions, scope, revocation, and `AbortSignal` before sharing an in-flight Promise, using reference-counted cancellation so one caller's cancel never kills another (`C-09`/`C-11`);
- retries, restarts and recovery do not repeat or lose work; deletion and uninstall leave no orphaned data, files, credentials or tasks; cache invalidation and historical references hold;
- personal memory and Character edits pass accurate asset IDs and declared effects (`asset:edit:<kind>:<id>`) to `UnifiedPermissionService`, verifying complete target sets and trusted callers on batch/undo operations.

Events: who emits which change, whether it is a fact, progress or diagnostics, whether names, payloads and identifiers are consistent, whether publication happens after commit, and whether consumers really react. Refresh is plugin-owned: data changes are announced with a scoped `invalidate(target)` over the one shared SSE stream and pages react through `onRefresh`. Flag shell-side polling, blind global broadcasts, `location.reload()` and guessed staleness TTLs. Verify operation → state → event → consumer result; asserting that `emit` was called is not enough.

Assign creation, ownership, release and recovery of subscriptions, timers, connections, processes, background tasks and caches, and verify repeated start, exit and restart.

## 8. AI capabilities and Prologue

List every production AI entry: chat, one-shot text, structured output, images, OCR, audio, tool calls and agent runs. Check the real production call chain, not the imports: every model call goes through `horizontal/agent-host`, and one Home has one executing process. Trace Character edits across two rounds to verify the running round keeps its startup snapshot while the next round resolves current definitions and enforces cancellation/revocation at the final write boundary. Compare with the Prologue version actually vendored and its public API, and sort findings into: supported by the SDK but misused; module-internal cleanup; shared within the product; business-independent with a stable contract, worth pushing down to Prologue; product identity, domain semantics, permission policy or experience decisions that stay in the product.

Check model and credentials, context, tools, identity, permission, side-effect checks, budget, usage, events, timeouts, cancellation, persistence, recovery and artifact publication. Look for direct provider calls, old executors and fallbacks that bypass constraints, and for side effects after the run ended, a permission was revoked or configuration changed. Repeated calls and consecutive failures are not aborted automatically; the facts go to the model and the user is told.

Reply language is set in exactly one place by the platform (`reply-language/<lang>.md`, `AgentStartAuthority.reply_language`). Flag prompts, Skills, methods or plugins that hard-code a reply language or branch on language. Bounded one-shot calls state `reply_language` explicitly (`"follow"` for text a person reads, `"none"` for structured extraction), and untrusted user-side material is isolated with `fencedMaterials`.

Prompts ([PROLOGUE-AI.md §13.6](../platform/PROLOGUE-AI.md), [prompt governance](../../specs/prompt-governance/spec.md)):

- every instruction, agent role, base and helper prompt, judgement prompt and system skill is registered in one of three classes: `editable`, `internal` (never shown, never exported, every write path refuses) or `user-owned`; no unregistered hard-coded prompts or bare strings in modules, platform services or the host;
- model-facing text is a single English copy; a content hash replaces version numbers; there are no `.en.md` pairs and no wording history;
- scenario methods are Skills assembled onto Characters and read on demand; hard rules do not live in Skills;
- dynamic assembly keeps the cache zones stable: a static tool surface with no mid-round schema changes and deterministic order, with stable English tool names, side-effect labels and descriptions regardless of UI language; a static `system` part free of UUIDs, millisecond timestamps and volatile state; per-round host instructions stay in the dynamic system zone as instructions, never demoted to data; hot usage state and recalled memory go in the late zone; attachments stay anchored to the original user message;
- a change to context assembly, Skill application or cache telemetry updates `OBSERVATION_COVERAGE_PLAN` ([observation](../horizontal/observation.md)).

Skills and Characters have no versions: the latest is always used and saving takes effect; who may change them is a `UnifiedPermissionService` setting. Flag version chains, draft/publish tracks and rollback locks.

When a capability is exposed as an MCP tool or agent tool, check that the model can understand and choose it: clear name, description, constraints and side effects; stable, composable input and output; no heavy overlap; correct project, account and permission context; on-demand discovery instead of loading every tool; failures the model can act on; results linked to real artifacts and run records. Subagents, background tasks, workflows and schedules inherit the parent's enabled capability set; they may not widen it, and must not be silently stripped.

For each shared or pushed-down capability, state its consumers, contract, dependency direction, order of change and verification; finish moving the consumers and remove the replaced path. Confirm the SDK workspace and its owners before any cross-repository change.

## 9. Front-end quality, interaction and user flow

Read [DESIGN.md](../../DESIGN.md), the [design and UI Skill](../../skills/molis-design-ui/SKILL.md) and use the component catalog (`/__ui/catalog`). Judge real pages and real operations; "it opens and clicks" is not done.

Check hierarchy, layout, type, spacing, colour, icons and motion; simplicity without hiding needed information; density; primary, secondary and destructive actions; duplicated cards, excess borders, dead whitespace and needless layers; consistency of pages, components, terms and interactions; dialogs, drawers, tabs and pages used sensibly; narrow widths, long text, scrolling, focus, keyboard and basic accessibility; loading, empty, failure, partial success, no permission and offline states; flicker, layout shift, lost input and duplicate submission.

Text, language and appearance ([text and appearance](../../skills/molis-plugin-dev/text-and-appearance.md)):

- the product supports Chinese, English and Japanese in parallel and must extend to more languages: flag any new binary language branch (`=== "en"`, `startsWith("zh")`) and any hard-coded locale format (`Intl.DateTimeFormat("zh-CN")`, `.toLocaleString("en-US")`, `<html lang="zh-CN">`, `.join("、")`);
- UI text uses `t("<owner>.<place>.<element>", params)`; dates and numbers use the SDK `format` helpers; stored text is kept as `OwnedTextRef` / `TextRef`, never as a translation; logic never depends on a translated string; half sentences are not concatenated; the user's own content is not translated;
- errors reach the UI as structured `ActionError` translated at the exit, never raw codes, paths or text in another language;
- colours and fonts come only from semantic variables;
- switching language reloads the page with drafts restored and no leftovers of the old language; check all three languages and three widths, light and dark;
- copy follows the five measures (gentle, restrained, precise, neutral, discreet about internals) and the [glossary](../system/GLOSSARY.md), with no architecture or AI-engineering jargon.

Walk the user path: find the feature → understand it → meet prerequisites → act → confirm the result → continue. Check first-run guidance, examples, defaults and empty-state actions, and that finishing a setup or grant returns to the original task with its context. Check that project, account, selection and drafts survive across pages and plugins, and that back, cancel, close, undo and re-entry behave as expected. Experienced users need shortcuts. Plugins only provide content in workbench slots; they do not open whole pages or hijack the window (exceptions in [shell page exceptions](../../specs/shell-page-exceptions/spec.md)).

Check that front end and back end agree on state, distinguishing "request accepted", "running", "done" and "artifact published", including optimistic updates that fail, several windows, reloads and event reconnection. Verify visuals and flows with the real UI and screenshots; structural assertions do not prove experience quality.

## 10. Configuration, security, performance and release

Runtime enforcement exists only for the twelve hard safety floors `C-01..C-12` ([security invariants](../system/SECURITY-INVARIANTS.md)). Any new runtime block, timeout kill, confirmation dialog, read-only lock or precondition must pass all three admission questions, or it is rejected:

1. Does it directly protect one of `C-01..C-12`, or prevent irreversible external damage?
2. Can it not be moved forward into development guidance, a Skill or Plugin Studio Advanced Settings?
3. Can it not be replaced by "permissive by default, effective at once, one-click undo or a gentle reminder"?

Also ask, for every change: does it interfere with how a plugin is used or decide for the user? Does it add authorization beyond the floor to a call between plugins, tools, subagents, Skills or MCP in the same scope (`scope_default` lets these through)? Does it hard-code a refresh period, a business size or count limit, or a plugin name?

Configuration and security:

- defaults, sources and override order are unified; configuration changes affect current and later runs predictably;
- all permission, grant and trust decisions go through `UnifiedPermissionService`: grants are long-lived by default (only "this time only" or a manual revoke ends them), natural user actions are the grant, there are no hand-made TTLs, environment-hash expiry, private `*-authority.ts` / `*-policy.ts` / `*-grants.ts` tables or second allow-lists;
- credential rotation, revocation, deletion and account switching are consistent; secrets never reach logs, events, errors, model context or artifacts, and code only holds references;
- external input, paths, URLs, redirects, process arguments and file access are validated at the real boundary; for material fetching, verify direct-paste vs plugin-initiated authorization and redirects separately, asserting with refusal tests that hostnames resolving to loopback or cloud metadata send no request ([C-04](../system/SECURITY-INVARIANTS.md)).

Every changed security boundary has a test that asserts the refusal itself.

Performance and diagnostics: blocking on startup and common paths; repeated queries, repeated initialization, unbounded scans and full refreshes; resource growth over long sessions; timeouts, cancellation and backpressure that really work; errors that keep their cause; no swallowed errors, fake success or infinite retries. Count the requests per user operation and the catalog lookups, permission checks and database opens per request. Business limits and page sizes belong to plugins, built on the platform's paging, streaming and `BlobHandle` primitives; the platform only enforces real physical and DoS floors and never silently truncates plugin data.

Release: in the pre-release phase there are no existing users and no migrations; verify that a clean v1 and a normal restart agree, with grants and directory roots restored. Check that sources, build output and the release package agree, that required resources, scripts and runtime dependencies are present, that development caches, archives and duplicate dependencies stay out, and that nothing depends on tools or paths of one development machine.

Every optimization or safeguard must answer a real problem.

## 11. Remove what is unused, duplicated or stale

Look for dead code, duplicate implementations, old entries, retired configuration, redundant dependencies, compatibility layers, stale tests, old docs and duplicate release assets. Before deleting, check dynamic loading, plugin registration, build scripts, public API and external consumers; "no import" does not mean unused, and a test referencing something does not mean it must stay.

Zero dead code: when a restriction, check, kill, signature tier, version or schema lock is removed or relaxed, the same change removes its implementation, glue code, configuration switches (no `if (false)` or default-off branches), error codes, dictionary entries in every language, invariant docs that no longer hold and tests that only locked the old limit. Delete what is clearly removable together with its exports, dependencies, references, tests and docs; list what lacks evidence as a candidate with the reason.

Unify duplicated terms, concepts and interface names. Check that docs and UI no longer advertise removed or unfinished features.

## 12. Tests versus expected behaviour

Review the unit, integration and end-to-end tests, fixtures, mocks and snapshots themselves, not just whether they pass. When implementation and test disagree, decide whether it is a product regression, a changed requirement with a stale test, a test design error, missing coverage or an unclear expectation. Do not assume the test is wrong, and do not treat an old assertion as a permanent requirement.

Check whether tests call the current production entry or a retired one; whether mocks match real interfaces, events, errors and timing; whether heavy mocking bypasses registration, discovery, permissions or persistence; whether fixtures carry the relevant production constraints; whether tests depend on old defaults, identifiers, states or static plugin lists; whether they read stale build output; whether snapshots only preserve old output.

Check that tests really verify return values, errors, persistence, events, side effects, permissions, isolation and recovery. Flag tests that only assert "does not throw", a field exists or a mock was called; compute the expectation with the code under test; test only internals; would pass with an obviously wrong implementation; are over-bound to implementation detail; or keep being loosened to fit the code.

Flag tests that break the three "don'ts" of `AGENTS.md`:

1. tests that lock arbitrary numbers, literal style or wording details, or private implementation;
2. tests that serve non-security mechanical rate limits, cooldowns or ceremonial blocks;
3. tests that regex-scan source or doc text, or count things mechanically (checklists, spec wording).

Real security tests assert the actual refusal of a `C-01..C-12` floor. Under Decision 85 physical test isolation and the Boy Scout rule, new plugin and module unit tests default to `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` (zero unrelated built-in plugins mounted; throws `ISOLATED_HOST_CROSS_PLUGIN_DENIED` on accidental cross-plugin calls) rather than booting the full `local-host` + 20 built-in plugins, and any post-113 lane editing an existing plugin migrates its heavy full-host unit tests to `createIsolatedPluginHarness` and removes duplicates. Plugin tests must never assert sibling-plugin presence, total built-in counts, exact localized copy, or private CSS/DOM internals. Add assertions to the owning feature's existing test file rather than opening a one-off file per fix; browser tests cover golden paths using `data-testid` or ARIA roles, reuse one Chrome per fixture scenario, and avoid fixed `≥500 ms` sleeps.

Before handling a failure, classify it: product regression, intended change, brittle white-box test, test defect, environment or timing. **Strict anti-slippage rule**: only genuine white-box brittle tests (hardcoded copy, exact counts, private DOM internals, or booting unrelated built-in plugins) may be modified or deleted when a clean domain change exposes them — **never** weaken, skip, or delete `C-01..C-12` refusal or public contract assertions, and always list modified/deleted brittle tests with rationale in the PR description for reviewer verification. Never get green by skipping, swallowing errors, stretching timeouts without evidence or deleting key assertions; intermittent failures go into `tests/quarantine.json` with an owner and an expiry date. Review `skip`, `todo`, quarantine entries and CI exclusions: is the reason still valid? Restore important regressions that can run reliably. Spec acceptance IDs appear in the name or comment of the test that proves them.

### Plugin result, pagination and resource coverage

When reviewing pagination, large payloads, or shared resource budgets:
- Trace results beyond former business limits through action schema, owner storage, consumer, and synced copies, verifying the last item/character, opaque SDK cursor continuation under the original caller (and rejection for a different caller/object or revoked grant), terminal cursor, and distinction between caller cancellation and provider disposal.
- For large notifications, subject readers, and shared buffers, verify optional extensions, complete default text, Unicode ranges, event-loop yielding, and that any remaining bound protects a genuine `L5` physical/DoS floor (see [CODE-QUALITY-AND-ANTICORRUPTION.md §4.2](../system/CODE-QUALITY-AND-ANTICORRUPTION.md)) rather than an arbitrary business cap.

## 13. Handbooks and the three development Skills

Docs, handbooks, package READMEs, review prompts (`docs/prompts/`) and the three development Skills change in the same pull request as the platform architecture, permission model, plugin protocol, UI rules, gates or SDK contracts they describe. Final rewritten Skills and handbooks are a single English copy (decision 74); no overturned rule may remain.

- [`skills/molis-plugin-dev/`](../../skills/molis-plugin-dev/SKILL.md) covers owners, protocols, registration, discovery, external entries, permissions, events, data, lifecycle, front-end experience, testing, docs and release assets, and every new multi-plugin scenario's opt-in manifest block. Plugin Studio uses the same guidance as Advanced Settings in the builder prompt, so a change there changes how plugins are generated: verify it in the Isolated Test Sandbox.
- [`skills/molis-prologue-ai/`](../../skills/molis-prologue-ai/SKILL.md) and the [Prologue AI handbook](../platform/PROLOGUE-AI.md) cover product, host, plugin, domain module and Prologue responsibilities; the call chain from user trigger to artifact; a minimal complete example with real file locations; model, credentials, context, tools, permission, budget and usage; registration and events; streaming, structured output, errors, cancellation, timeouts and recovery; common mistakes, testing and acceptance.
- [`skills/molis-design-ui/`](../../skills/molis-design-ui/SKILL.md) and `DESIGN.md` cover UI, design, motion, type, settings pages and appearance.

The handbook explains architecture and examples; the Skill guides execution; they link to each other instead of copying. Examples must match the real API; unsupported capabilities are not written as implemented. Check paths, links and trigger descriptions by walking representative development scenarios. Quality standards that are not `C-01..C-12` belong here, as soft guidance, not as runtime blocks.

## 14. Implement in dependency order and verify on real paths

Order: real bugs and permission or state problems → contract and integration gaps → module boundaries → sharing and SDK extraction → cleanup → handbooks and Skills. Tie every change to a concrete problem, evidence and acceptance; finish small complete paths rather than piling up unverified refactors.

Verify by tier (Decision 85, [parallel development §5–7](../system/PARALLEL-DEVELOPMENT.md)): **T0** during coding (`pnpm --filter <pkg> run build` or `tsc --noEmit` + single-file `node --test`, 2–10 s, bypassing the global machine slot); **T1** once before PR review and once after batching blocking fixes (`pnpm build`, `node scripts/affected-tests.mjs --run`, `pnpm health:check`, `pnpm boundary:check`, `pnpm secrets:check`); **T2** (`.github/workflows/full-suite.yml`) in CI only — never locally and never demanded on routine PRs — reserved for nightly `main`, stage gates (`57`/`76`/`90`), and core engine swaps (`packages/storage`, `packages/kernel`, `@prologue/sdk`). Follow the **3-checkpoint efficiency self-audit (`pnpm dev:efficiency`)**: mid-session pulse (`--hours 4` every ~30 min / ~25 tool calls or after 2 consecutive test/CI failures — stop and fix the workflow leak if `TEST_SPAM`, `BUILD_SPAM`, `CI_POLL_LOOP`, `GIT_CHURN`, `COORD_SPAM`, or `NON_DEV_RATIO_HIGH > 40%` triggers), T1 pre-PR handoff (`--hours 24` once, recording any red flags/actions in the PR), and weekly/stage-gate audit (`--hours 168` at `57`/`76`/`90` to keep non-dev overhead `< 30%`); efficiency flags are self-corrective diagnostics, not PR-blocking grounds on their own. Only a check that holds a `C-01..C-12` floor or prevents real damage, and passes or fails on the working tree, becomes a guardrail (no number that may only go down against the merge-base); other quality rules go into the development requirements, the Skills and the review prompts, with method and examples. See [tooling/gates/README.md](../../tooling/gates/README.md).

Representative end-to-end scenarios:

- first install, configuration, grants, discovery and use;
- the same capability called from the UI and from MCP;
- collaboration across plugins, events and UI feedback;
- AI initiation, tool choice, execution and artifact reading;
- cancellation, failure, restart and recovery midway;
- revocation, account or project switch;
- clean v1 creation, restart, and plugin lifecycle changes.

Verify extension through the real extension path (a representative plugin, or a removable test plugin): registration, loading, discovery, calls, events, disable and uninstall. Do not inject objects in tests to skip the mechanism under test. Create real interleavings for concurrency; verify that retries have no duplicate side effects and that failure or cancellation publishes no result. Use an isolated Home (`MOLIS_WORK_HOME` or `pnpm dev`), never the real one.

Keep source review, mocks, real integration, hands-on product use and user acceptance apart. Do not rerun valid evidence mechanically; do not hide what was not verified.

## 15. Delivery and completion

Deliver a traceable result with:

- the feature, plugin and module inventory and review depth;
- problems by severity, with evidence, root cause and outcome;
- module boundary judgements and the key call chains after the fix;
- per-plugin conclusions on implementation, contracts, integration and experience;
- conclusions on data, state, events, permissions and lifecycle;
- what was pushed down to Prologue, shared in the product, kept in the business layer or deferred, and why;
- old/new implementation switch-overs and code and dependency cleanup;
- test expectation fixes, regression fixes, added coverage and what remains unverified;
- front-end improvements with evidence from real operation;
- links to the updated handbooks and Skills;
- verification results, limits, open items and their owners.

Separate "confirmed, inferred, unverified" and "done, in progress, awaiting decision". A suggestion is not a fix, a handover is not closure, a green run is not product completeness. Keep going on authorized, well-evidenced work; do not stop after a first scan or partial fixes, and do not expand speculative refactoring without end.

Finished means: module responsibilities are reasonable, code ownership is clear, development contracts hold, capabilities are discovered and used correctly, behaviour is consistent across features, user flows are smooth, failures recover, tests match the valid expectations, docs match code, and later development has guidance it can follow.
