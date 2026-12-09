# Repository anti-corruption pass

> **Note:** Permanent everyday code-quality and anti-corruption standards have been promoted into [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md). Treat this prompt as a periodic audit and remediation workflow, not as hidden coding norms.

You are running an anti-corruption pass over the whole Molis Work repository: find where code and architecture have drifted from the rules, and **fix, refactor, clean up, verify and write the rules down**. A report alone does not count as done.

This prompt says what the pass must achieve. [Repository systematic review](repository-systematic-review.md) says what to check and how; its sections 1–15 all apply, and its section 15 defines delivery. The authority above both is [`AGENTS.md`](../../AGENTS.md), [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md), [decision 70](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-70), [decision 74](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-74), [decisions 85](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-85) & [86](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-86) ([parallel development](../system/PARALLEL-DEVELOPMENT.md) and [batch & lane runbook](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md)), and [decision 87](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-87). The first pass (2026-10) is recorded in the [archived anti-corruption spec](../../specs/archive/repository-anti-corruption/spec.md); do not redo what it closed, only check for regressions.

## Goals

1. **Easy to extend.** A new plugin, integration, AI capability, setting or UI entry joins through declarations and extension points, changes only its own package, and touches no list in the host or workbench. Multi-plugin scenarios work through opt-in manifest blocks that official, self-made, Studio-generated and third-party plugins use identically.
2. **Safe for many people in parallel.** Every piece of code has a clear owner; parallel work changes different files and rarely meets in a hotspot; public contracts change through a process; CI catches regressions before merge; collaboration rules live in the repository, not in one session's memory.
3. **Clear call chains that are easy to change.** Each capability has one implementation path, traceable from the UI or entry point to domain, storage and model; the five main chains (permission, plugins, models, actions, refresh) each exist once. Changing a requirement, fixing a bug or adjusting an interaction has a small, predictable blast radius, is protected by tests, and errors point to the exact step.
4. **No compatibility logic and no needless restriction.** There are no existing users. No code exists for old data, old definitions or old behaviour; every database has one current schema created idempotently. No runtime restriction exists beyond the `C-01..C-12` hard safety floor, and no version number, signature tier or schema lock exists for its own sake.

Section 7 turns these goals into acceptance criteria.

## 0. Preconditions, scope and authority

**Before you start:** check open pull requests and `git worktree list`, keep hub-file edits inside dedicated Contract/Foundation PRs, and agree disjoint write directories with work in progress ([parallel development](../system/PARALLEL-DEVELOPMENT.md)). Use stacked branches when a lane genuinely depends on an unmerged branch instead of waiting idly, and do not maintain manual `#1743` double-entry or CI polling loops.

**Scope:** the whole repository, not only recent code. Every workspace package gets at least one structural review and a package card (section 4.4), not just a name in a list. Depth follows risk; mark what was not examined deeply or could not be verified.

**Authority:**

- Routine, reversible, well-evidenced fixes, cleanups and refactors: do them on your own branch, one topic per pull request.
- Breaking changes to contracts (manifest fields, action contracts, MCP tool names, plugin SDK exports, events) need no transition period in the pre-release phase: change the baseline in place and update every consumer in the same change ([CONTRACT-CHANGES.md](../system/CONTRACT-CHANGES.md)).
- Ask the user first for everything on the `AGENTS.md` red-line list: touching the running real Home, changing the vendored Prologue package or upstream, pushing, opening a pull request, releasing, changing gates or CI, changing product semantics, overturning a decision, or relaxing any `S-*` security boundary from reject to allow (which must include a reject→allow comparison table and exact diff); also merging into `main`, deleting other people's branches or worktrees, discarding changes in the main checkout and changing repository settings. **Coordinator ≠ user**: verify every claimed prior user ruling in `decisions.md` or the owning `spec.md`; never substitute a coordinator note for user approval.
- Never add a migration, a compatibility read or a one-off patch for an old Home, and never ask whether to keep or migrate one: an old development Home is deleted and rebuilt.
- **How to ask:** ask decisions as popups, never buried in a report. Give 2–4 options, the recommended one first and marked "(recommended)", each with what it does, its effect and its cost; start with the concrete scenario in plain language. Finish the work that does not depend on the answer first, then ask in batches of at most four. Record questions and answers in the spec's decision log.

## 1. Inputs

1. [`AGENTS.md`](../../AGENTS.md) in full, especially the hard constraints and the build and test rules, together with [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md).
2. [Repository systematic review](repository-systematic-review.md), sections 1–15.
3. Permanent platform rules (`C-01..C-12`, the three-question admission gate, `S01..S22` opt-in manifest scenarios, the five main chains, permission single-chain, non-interference, zero transitional scaffolding, and the Zero Dead Code 6-item checklist) in [`AGENTS.md`](../../AGENTS.md) and [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md).
4. The current owner map ([SSOT-MATRIX.md](../SSOT-MATRIX.md)), architecture ([ARCHITECTURE.md](../system/ARCHITECTURE.md)), package boundaries ([PACKAGE-BOUNDARIES.md](../system/PACKAGE-BOUNDARIES.md)) and the open work in [specs/BACKLOG.md](../../specs/BACKLOG.md).
5. History, for regression checks only: the [archived anti-corruption spec](../../specs/archive/repository-anti-corruption/spec.md), the [archived systematic review](../../specs/archive/repository-systematic-review/spec.md) and the [2026-09-30 health report](../archive/reviews/code-health-report-2026-09-30.md).

## 2. Behaviour baseline

Not changing product behaviour is the precondition of anti-corruption work. Take the live requirements, acceptance criteria and cross-feature scenarios as the expected behaviour. After every structural slice, rerun the affected scenarios and tests. Every behaviour change needs a basis (a spec or a user decision); it must never appear as a side effect of a refactor.

## 3. Measure first

Before changing anything, measure and write into the spec (and measure again at the end):

- **Cost of change:** how many files and packages recent requirement pull requests touched, which hotspots they hit, and every place a new plugin or capability actually had to change.
- **Conflict hotspots:** the source files changed by the most pull requests, grouped as large files, public contract files, shell and aggregation files, and registration files.
- **Boundary leaks:** tests importing package internals, the width of the host's export surface, runtime logic in `packages/contracts`, cross-layer and deep imports, hard-coded plugin names in platform code.
- **Call cost:** requests per user operation, catalog lookups, permission checks and database opens per request.

These numbers are evidence for the pass, not new gates.

## 4. Work areas

All fifteen sections of the systematic review apply. The areas below are the ones the four goals depend on.

### 4.1 Remove compatibility logic

Do this first: once compatibility code is gone, the layering, call-chain and large-unit work faces far less code.

Remove, wherever found (inventory the whole repository again):

- data migrations, upgrade chains, pre-migration backups, dormant Home or SQLite upgrade-continuity and rollback engines;
- modules and read paths that exist only for historical data;
- old identities, old names and aliases; old routes and redirects; old import formats; browser-storage key migrations; entries kept only for retired actions;
- historical values in contracts kept only for stored history, and any "read leniently, write strictly" handling;
- version numbers that exist for their own sake: plugin versions and upgrade sections, Skill and Character versions, prompt versions, `@version` markers, central version tables;
- runtime output-schema enforcement and `additionalProperties: false` locks;
- tests, samples and fixtures that exist only for the above.

Keep, because it is not compatibility:

- product history: goal events and timelines, artifact versions (fixed versions people keep and reference), undo, run records, notification records;
- the minimal `C-12` floor: the single-Home exclusive write lock, idempotent `CREATE TABLE IF NOT EXISTS`, and the conflict exit for real multi-device sync;
- sync protocol compatibility between devices;
- the optional, plugin-declared `supersedes` migration helper (an upgrade is a new plugin).

Afterwards, a store opened by the current code either works or refuses clearly; it never migrates silently. Rules and docs that required keeping history are changed in the same pass.

### 4.2 Call chains

Trace these chains end to end and keep [CALL-CHAINS.md](../system/CALL-CHAINS.md) matching the code: for each step its owner, input and output, permission and errors, events and result.

1. UI action → workbench client → host HTTP → `ActionService` → plugin or module → storage → `invalidate(target)` over the shared SSE stream → UI refresh.
2. External runtime over MCP → per-client authorization → `ActionService` → the same business path.
3. Assistant and agents: conversation → `horizontal/agent-host` → Prologue → tool call → `ActionService` → side-effect check → result and run record.
4. Plugin lifecycle: install or enable → validation → registration → `PartitionPluginHost` / `ExtensionHost` → catalog and discovery → disable or uninstall removes capabilities and UI together (grants stay).
5. Background: schedules and listeners → feed and signals → inbox → reminders and notifications.
6. Search, `@` references and placement: source declaration → index → object reader → permission → open location.
7. Memory: write gate → storage → recall → usage receipt → view and revoke in settings.
8. CLI, install and update.

Acceptance: one implementation path per capability; the same permissions, errors and events whether a capability is entered from the UI, MCP or the assistant; a call identifier that runs through the chain, so an error in the UI leads to the exact step and cause; private shortcuts around the unified entries removed.

### 4.3 Layers and boundaries

Check each layer against [DEVELOPMENT-REQUIREMENTS.md](../system/DEVELOPMENT-REQUIREMENTS.md) and [PACKAGE-BOUNDARIES.md](../system/PACKAGE-BOUNDARIES.md) and give each package a verdict. In particular:

- platform product services (`horizontal/`) hold policy and mechanism records only, never business facts or business rules;
- `packages/contracts` holds types, schemas and side-effect-free helpers only;
- the host's export surface separates assembly interfaces from consumer interfaces; modules do not export repositories as public API;
- dependencies are one-directional with no cycles; packages talk only through public contracts and narrow ports, never deep imports;
- the five main chains exist once each, with no second route around them;
- tests reach packages through public entries or test ports; a test process never loads one package from both `src` and its build.

### 4.4 Classes, methods and placement

Review package by package and produce a package card: public entries, what it owns and does not own, main files and each one's reason to change, misplaced classes and methods, duplicate implementations, suggested moves. Criteria:

- one reason to change per file and per class; plugin-specific logic lives in the plugin package; the host only composes and does local IO;
- a method lives with the owner of the data or rule, not copied into callers;
- routes, HTTP handlers and rendering hold no business decisions; stores and repositories make no network or model calls;
- one-off logic gets no abstraction; three or more duplicates suggest a missing one; an abstraction with no second user is a candidate for deletion.

### 4.5 Large units

List the largest files, classes and functions and review each by its reasons to change. Split units that mix several responsibilities into units that can be tested alone; keep units that are long by nature (copy tables, style sheets, static data, generated code) and say why. Start with those growing fastest and changed by the most pull requests. Length alone is not a defect, and no line-count gate exists (`113-2` retired the mechanical giant-unit gate to review guidance); see [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md), [DEVELOPMENT-REQUIREMENTS.md](../system/DEVELOPMENT-REQUIREMENTS.md) and the Skills for size review thresholds.

### 4.6 Extension points and the plugin platform

- **One way in.** Built-in plugins run per partition (personal space `personal` and each project are homogeneous partitions) and declare `registration` in their own `src/registration.ts` with only `manifest`, `create`, `package_name` and `factory_export`, beside their own `workbench` entry (never `runtime: { scope: "home" }` or `registration.runtime`, which `catalogProblems` rejects; Home-level execution is reserved strictly for platform-owned surfaces in `HOSTED_SURFACES`). Registries are generated by `node scripts/generate-plugin-registry.mjs` and never edited by hand; no hand-written build-time wiring is added.
- **All plugins are identical.** One SDK, independent partition databases, the single extension process, lazily loaded `srcdoc` iframes, identity by `plugin_uuid`, same names allowed. Only the presentation layer may show an official label. No runtime branch on source, no signatures, publisher trust tiers or plugin versions. Local file or network access is declared in the manifest and consented once at install; the grant is long-lived and revocable.
- **Package identity.** Follow the same UUID through first install, identical bytes, changed bytes, activation and uninstall. For a changed digest, check the person-owned confirmation, both author labels when they differ, and the explanation of inherited data, grants, connections and external accounts. The official badge comes only from the bundled catalog; the author is the text the package lists.
- **Platform defines protocols; plugins opt in.** For every multi-plugin scenario (`S01..S22`), the platform provides only the shared protocol and primitives (`refresh` action and event, scoped `invalidate(target)`, cursor paging, streaming and `BlobHandle`, the shared SSE stream). Business capabilities, refresh strategy and business limits are declared by plugins in their manifest. Platform code (`apps/`, `packages/`, `horizontal/`, `modules/`, `server/`) names no specific plugin, action or language-pack plugin and adds no private hook for a few built-in plugins.
- **Extension point list.** For each direction (built-in plugin, third-party plugin, integration, AI capability, Character and prompt, action and consumer, setting, shell entries, search source, memory scope, new module, new platform service, UI slot, UI language, OS platform), record how to add one, how many places it changes today and the target. A new built-in plugin changes only its own package and declarations. Prove it with a removable test plugin through the real path: install, discover, call, disable, uninstall.
- **Plugin Studio** is a specialized coding agent on the same Prologue loop, writing standard plugins, with Advanced Settings (switchable, editable soft guidance injected into the builder prompt) and an Isolated Test Sandbox. Its warnings never block installing.

### 4.7 Parallel development

- **Hotspots & hub ownership lock.** Aggregate files that every line of work edits become per-package registrations that the shell only reads; large public contract files are split by domain. Under Decision 85, hub files are locked to dedicated Contract/Foundation PRs; parallel plugin and business lanes never touch them casually. Acceptance: the hotspot table of section 3 drops clearly.
- **Ownership.** Every package or area has an owner in [SSOT-MATRIX.md](../SSOT-MATRIX.md) and `.github/CODEOWNERS`. The shared core is contracts, kernel, the action service, Agent Host and the shell; routine PRs verify with T1 (`pnpm build`, `node scripts/affected-tests.mjs --run`, guardrails) plus scoped CI, while the full suite runs in CI only nightly on `main`, at stage gates (`57`/`76`/`90`), or on core engine swaps (`packages/storage`, `packages/kernel`, `@prologue/sdk`).
- **Contract changes & zero transitional scaffolding** follow [CONTRACT-CHANGES.md](../system/CONTRACT-CHANGES.md): freeze minimal Wave 0 contract PRs (`<200` lines of pure types/interfaces, reviewed carefully) first; once parallel lanes start, evolve frozen contracts via additive optional fields rather than mid-wave renames/deletions; never slip temporary boolean/flag fields into `contracts` or build global `Map`/`WeakMap` transitional glue; in the pre-release phase, change unshipped baselines in place and update every consumer in the same change.
- **Public API changes.** Changing the public API of contracts or the plugin SDK means stating the impact on callers in the pull request; it is judged in review (`113-2` retired the API snapshots and `pnpm api:update`).
- **CI, merge queue and single-pass focused review.** A curated high-signal product subset (`≤80` files in `tests/ci-product-subset.txt`) and security invariants (Linux shards with Chrome hard preflight + `--fail-on-all-skipped`) run on PRs and `merge_group` honoring `test-selection` (fail-closed on `whole` or selector faults); nightly `main` full-suite regressions are fixed by the introducing lane within 1 working day (or quarantined with owner and `≤30d` expiry), and changes using dynamic imports, string-built routes, or runtime reflection explicitly run affected consumer tests at T1. Under batched Merge Queue (`min=3`, `HEADGREEN`, 5 min window), never wait idly — switch lanes, inspect your own log on batch bisect, and request temporary `min=1` only for urgent `main`-red/security hotfixes. PR reviews run in one focused **commit-by-commit** pass checking only the six hard blocking criteria (`C-01..C-12` & reject→allow user approval, three-question admission gate, permission single-chain anti-nesting, non-interference & platform zero-special-case, hub-file/frozen-contract/zero-transitional-scaffolding compliance, functional closure + Zero Dead Code 6-item checklist + verifying brittle-test deletion rationales & `F-TEST-03` ban), never bouncing PRs for style nitpicks. See [tooling/gates/README.md](../../tooling/gates/README.md) for what is checked.
- **Collaboration rules** live in [PARALLEL-DEVELOPMENT.md](../system/PARALLEL-DEVELOPMENT.md) and `AGENTS.md` points to it: 4-layer parallel model, `pnpm worktree:new` pre-warmed worktrees, hub lock, stacked branches, parallel writer subagents on disjoint subdirectories, role-based session hygiene (short writer sessions closing after PR; persistent thin Coordinator with summaries + `#seq` + `/compact` at wave boundaries), the vendored Prologue package, the machine slot (2–3 slots default, T0 fast path bypass), and worktree cleanup.
- **Pull request size (Decision 86):** run Step-0 Mandatory Pre-Batch Slicing & Mode Evaluation before cutting any worktree; keep every PR scoped to **1 plugin = 1 clean independent small PR** or **1 independent feature = 1 clean independent small PR** (batched 3–5 by Merge Queue + `test-selection`), **strictly forbidding mega multi-plugin / multi-feature PRs**. Thin `<200`-line Wave 0 contract/hub-splitting PRs land first; work sharing a coupled hub still splits into focused single-responsibility small PRs stacked inside one single-owner lane (`pnpm worktree:new <b> --from lane/<a>`), structured as clean step-by-step commits; avoid aimless tail follow-up PRs unless `main` is red or a `C-01..C-12` defect exists.
- **Feedback speed & test isolation:** T0/T1/T2 tiered testing (T0 2–10 s single-package build + `node --test`, T1 once pre-review), incremental builds, `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` (zero unrelated built-in plugins), Boy Scout migration of heavy full-host plugin unit tests whenever a plugin is touched, and strict anti-slippage cleanup of brittle white-box tests (never touching `C-01..C-12` or public contract assertions; rationale listed in PR body).

### 4.8 Ease of changing requirements, fixing bugs and adjusting interactions

- **Front end:** browser code is bundled and type-checked; each surface has its own client module; page state ownership and DOM `CustomEvent` names are registered (`packages/contracts/src/platform/dom-events.ts`); design-system primitives and semantic tokens are shared; the component catalog `/__ui/catalog` is the single place components are shown; shared style changes are checked with `pnpm visual:compare`.
- **Diagnosable:** structured logs and a call identifier along the main chains; errors are structured `ActionError` with codes declared through `defineErrorCodes` and prefixed by the owning package, translated at the exit; no empty `catch`, swallowed errors or fake success.
- **Tests that allow change:** tests go through public entries; plugin and module unit tests default to `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit` (zero unrelated built-in plugins, no cross-plugin or brittle copy/count assertions); contract tests guard module boundaries; golden end-to-end tests guard user flows; shared test utilities live in `packages/test-kit`; snapshots only for output that really must be frozen.
- **Traceable requirements:** spec acceptance IDs appear in test names or comments.
- **UI text:** stable keys per owner, three languages in parallel (Chinese, English, Japanese) and open to more; no binary language branches or hard-coded locale formats.

### 4.9 Close out earlier findings

For every open item in [specs/BACKLOG.md](../../specs/BACKLOG.md) that this pass touches, and every item of the earlier rounds, give a verdict: fixed (with evidence), still true (with plan and order), or no longer true (with reason).

### 4.10 New contracts end to end

Walk every contract added since the last pass along definition → registration → discovery → call → authorization → execution → return, and check disable, uninstall and revocation. Each needs at least one real consumer, a test that guards it and a section in the plugin development Skill; a contract with no consumer is deleted or marked inactive. Changes to the action contract or the kernel are checked against [action architecture §3](../../specs/action-architecture/spec.md).

### 4.11 Data and reliability

- Every stateful plugin has its own partition database (`<partition>/libraries/<plugin_uuid>.db`, `WAL`, `synchronous=NORMAL`, opened lazily); every table has one owner package; all databases go through `packages/storage` on `node:sqlite`.
- Each asset has one UUID; facts are written only in the owner's database; elsewhere only references plus captured information; no cross-database commits.
- Timers, subscriptions, connections and processes have clear creation, ownership, release and recovery; nothing polls in the background without a declared reason.
- List the SQLite files of a Home with their owners ([HOME-DATA.md](../system/HOME-DATA.md)) and keep backup and snapshot behaviour consistent with them.

### 4.12 Hygiene and docs

- Keep the repository shape rules of [REPOSITORY-HYGIENE.md](../system/REPOSITORY-HYGIENE.md): what lives at the root, in `docs/`, in `.impeccable/`.
- `vendor/` holds only controlled packages, each `.tgz` with `.sha256` and `.provenance.json`; `vendor/prologue-sdk/` holds only the package in use.
- New open work goes into [specs/BACKLOG.md](../../specs/BACKLOG.md), not a new list.
- SSOT, `PRODUCT.md`, READMEs and code agree; finished specs are archived per [specs/README.md](../../specs/README.md).
- Merged worktrees and local branches are listed and cleaned up.
- Experimental and sliced features each get a status; those with no user entry or already replaced get a removal plan.

### 4.13 Gates

Since `113-2` (decision 70) a check may block a merge only if it holds a `C-01..C-12` floor or prevents real, irreversible damage, and it passes or fails on the working tree alone: no number that may only go down, no merge-base comparison, no baseline. Today CI runs `pnpm secrets:check`, `pnpm boundary:check`, and the 8 guardrails in `pnpm health:check` ([tooling/gates/README.md](../../tooling/gates/README.md)); everything else (quality, performance, style, state-machine tidiness, naming) moves forward into development requirements, Skills and Plugin Studio Advanced Settings. Do not add gates or tests that regex-scan source or docs or count things mechanically. Every guardrail gets one mutation check proving it really blocks. Changing a gate or CI needs the user's approval first. What exists today and how it is measured is in [tooling/gates/README.md](../../tooling/gates/README.md) and [scripts/gates/README.md](../../scripts/gates/README.md).

### 4.14 Handbooks and Skills

Developers and coding agents write code by the Skills and handbooks; when those lag behind the code, old patterns get copied into new code.

- Inventory: the three development Skills (`skills/molis-plugin-dev/`, `skills/molis-design-ui/`, `skills/molis-prologue-ai/`), `AGENTS.md`, [CODE-QUALITY-AND-ANTICORRUPTION.md](../system/CODE-QUALITY-AND-ANTICORRUPTION.md), [DEVELOPMENT-REQUIREMENTS.md](../system/DEVELOPMENT-REQUIREMENTS.md), each package README's development requirements, the `docs/platform/` handbooks and the review prompts in `docs/prompts/`.
- Runtime consumers: Plugin Studio uses the plugin development guidance in its builder prompt; verify changes in the Isolated Test Sandbox.
- Consistency: interfaces, fields, paths and commands in the Skills exist in the code; examples compile or run; the Skills do not contradict each other.
- Final rewritten Skills and handbooks are a single English copy; no overturned rule remains.
- Templates that agents copy point only to plugins that already follow the current rules. `AGENTS.md` stays short; the pull request template and review checklists match the current rules.

### 4.15 Concepts and naming

One name and one definition per concept in [GLOSSARY.md](../system/GLOSSARY.md); merge synonyms and rename code to match.

### 4.16 Code style and static checks

Biome covers the minimal rule set (floating promises, empty `catch`, explicit `any`, `as unknown as`, leftover debug output) as `pnpm lint` and an editor reminder, not a CI gate; all packages inherit the same strict TypeScript base. Rust, Swift, shell and Python are checked with `node scripts/gates/native-checks.mjs <rust|swift|shell|python>`.

### 4.17 Dependencies and the Prologue SDK

- Find unused, duplicated, outdated and advisory-affected dependencies; keep Node and pnpm versions identical locally, in CI and in release.
- Molis Work depends on one Prologue package built from a named commit on upstream `main`, with no patches on top; changing it needs the user's approval and is its own pull request.

### 4.18 Security invariants

Every security boundary is written in [SECURITY-INVARIANTS.md](../system/SECURITY-INVARIANTS.md) with its code location and a test that asserts the refusal itself. Only `C-01..C-12` justify runtime enforcement — every proposed runtime block, timeout kill, confirmation dialog, read-only lock, or precondition must pass the **three-question admission gate** (① directly protects `C-01..C-12` or prevents irreversible external damage? ② cannot shift left into docs/Skills/Studio Advanced Settings? ③ cannot be replaced by permissive-by-default + immediate effect + undo/gentle hint?); anything failing any question is moved into guidance and removed together with all 6 dead-code classes (implementation, glue, switches, error codes, trilingual keys, obsolete docs/tests). Run `pnpm secrets:check` before every push.

### 4.19 Consumer readiness: proposals only

New capabilities such as automatic updates, crash reporting and observability, online backup, app notarization, cross-platform desktop builds and a future plugin marketplace service (where plugin signing would live) are out of scope. Give a proposal with cost, dependencies and order for the user to decide.

## 5. Order and verification discipline

**Order:** stop the bleeding, then govern.

1. Real defects and permission or state problems; contract and integration gaps.
2. Remove compatibility logic and needless runtime restrictions (section 4.1, 4.18).
3. Conflict hotspots and call chains.
4. Layer and boundary moves.
5. Large units and plugin assembly, slice by slice.
6. Sharing and SDK extraction; cleanup.
7. Handbooks, Skills and collaboration docs.

**Each slice** states the real problem, evidence, new boundary, cost and the affected behaviour and tests; afterwards rerun the affected scenarios and tests and update the measurements of section 3.

**Branches:** start from the latest `origin/main`; one topic per pull request; sync by merging `origin/main` and resolving conflicts by hand (there are no merge drivers since `113-2`); do not accumulate unverified refactors.

**Tests:** never skip, loosen or delete key assertions to pass. Tests protect behaviour and protocols, not accidental implementation. When code moves, move its tests to the new entry; no test keeps calling a retired implementation.

**Regression discipline** (Decision 85, details in [PARALLEL-DEVELOPMENT.md](../system/PARALLEL-DEVELOPMENT.md) sections 5–8):

- **T0 coding loop (2–10 s, bypasses global machine slot):** build only the touched package (`pnpm --filter <package> run build` or `tsc --noEmit`) and run `node --test <file>` (or 1–3 explicit non-browser unit files via `node scripts/run-tests.mjs`);
- **T1 pre-review handoff (once per finalized PR, and once after batching blocking review fixes):** run `pnpm build`, `node scripts/affected-tests.mjs --run`, `pnpm health:check`, `pnpm boundary:check`, and `pnpm secrets:check`;
- **T2 full suite (CI only, never locally and never demanded on routine PRs):** runs only nightly on `main`, at stage gates (`57`/`76`/`90`), or on core engine swaps (`packages/storage`, `packages/kernel`, `@prologue/sdk`);
- **3-checkpoint efficiency self-audit (`pnpm dev:efficiency`):** mid-session pulse (`--hours 4` every ~30 min / ~25 tool calls or after 2 consecutive test/CI failures — stop and fix leaks immediately on `TEST_SPAM`, `BUILD_SPAM`, `CI_POLL_LOOP`, `GIT_CHURN`, `COORD_SPAM`, or `NON_DEV_RATIO_HIGH > 40%`), T1 pre-PR handoff (`--hours 24` once, noting any red flags and corrective action in the PR), and weekly/stage-gate check (`--hours 168` at `57`/`76`/`90` keeping non-dev overhead `< 30%`);
- during a regression run, change no source, script, `package.json` or `skills/` in that checkout; never build concurrently;
- keep full output; classify failures cleanly (under the anti-slippage rule, only genuine white-box brittle tests — hardcoded copy, exact counts, private DOM, pointless full-host boot — may be edited/deleted, with rationale listed in the PR body and never touching `C-01..C-12` or public contract assertions; use a clean baseline worktree to separate real regressions from pre-existing failures);
- stop processes only by pid.

**Environment:** use an isolated Home (`MOLIS_WORK_HOME` or `pnpm dev`) and never hold the real Home's storage lock. Confirm the Prologue workspace and its owners before any cross-repository change. Never reset or overwrite other people's uncommitted changes.

## 6. Delivery

Keep one spec for the pass that links earlier rounds instead of repeating them. Deliver per section 15 of the systematic review, plus:

1. the measurements of section 3, at the start and at the end;
2. the compatibility and restriction removal list: what was removed, what was kept and why it is not compatibility;
3. the inventory of features, plugins and modules with review depth; a package card per package;
4. problems by severity with evidence, root cause and outcome;
5. links to the call-chain docs and the key changes per chain;
6. the layer verdicts and violations;
7. the large-unit list with verdicts and splits;
8. the extension point list and the extension rehearsal results;
9. parallel development: hotspot results, ownership, contract process, public API impact notes, CI changes, feedback speed, collaboration docs;
10. per-plugin conclusions on implementation, contracts, integration and experience;
11. conclusions on data, state, events, permissions and lifecycle, with the database owner table;
12. what was pushed down to Prologue, shared, kept in the business layer or deferred, and why;
13. glossary changes;
14. static check coverage;
15. dependency and Prologue SDK status;
16. the security invariants and their tests;
17. old/new switch-overs and cleanup results; feature status decisions;
18. new or changed guardrails with their mutation checks;
19. verdicts on earlier findings (section 4.9);
20. test expectation fixes, regression fixes, added coverage, compared with the behaviour baseline;
21. the handbook and Skill inventory, verification and links;
22. decisions waiting for the user and the consumer-readiness proposals;
23. what was not verified and why.

Separate "confirmed, inferred, unverified" and "done, in progress, awaiting decision". A suggestion is not a fix, a handover is not closure, a green run is not product completeness.

## 7. Completion criteria

Accept by the four goals, together with the final standard of the systematic review's section 15.

**Easy to extend**

- Built-in plugins have one assembly path; a removable test plugin proves that a new plugin changes only its own package and declarations.
- Every extension direction has a documented path; rehearsed features meet their targets or have a plan.
- Platform code names no specific plugin and has no private hook; multi-plugin scenarios work through opt-in manifest blocks.

**Safe in parallel**

- The hotspot table of section 3 has dropped clearly; aggregate files have become per-package registrations.
- Ownership is in SSOT and CODEOWNERS; the contract process works; CI runs the product subset.
- Collaboration rules are in the repository and `AGENTS.md` points to them.
- The glossary is complete.

**Clear call chains**

- The call-chain docs match the code; each capability has one path; each of the five main chains exists once; an error in the UI leads to the exact step.
- Tests that import package internals are clearly fewer and do not grow.
- Skills and handbooks have been walked through with representative development scenarios; plugin development guidance changes are verified in Plugin Studio's sandbox.

**No compatibility logic and no needless restriction**

- All compatibility logic found is removed; what remains is listed with the reason it is not compatibility.
- Every database has one current schema created idempotently; the old development Home is rebuilt, not migrated.
- Runtime enforcement is limited to `C-01..C-12`, each with a refusal test; versions, signatures, schema locks and private permission tables are gone together with their dead code.
- `AGENTS.md`, the handbooks and the three Skills are updated.

**Common**

- Every earlier finding has a verdict and evidence; the dependency and Prologue SDK status is confirmed with the user.
- The behaviour baseline has not regressed; `pnpm build`, `pnpm typecheck:all`, `pnpm boundary:check` and CI pass.
- The pass does not stop after a first scan, a suggestion list or partial fixes, and does not expand speculative refactoring without end.
