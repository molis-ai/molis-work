# Parallel development: sessions, worktrees and subagents

Status: current ([Decisions 85](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-85) & [86](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-86), 2026-12-06). Multiple people and agents work on this repository on the same machine at the same time. This guide defines the **High-Efficiency Parallel Operating Model** — Mandatory Step-0 Pre-Batch Slicing & Mode Evaluation, thin Wave-0 contract/hub-splitting unblocks, **per-plugin and per-feature independent small PRs** (strictly forbidding mega multi-plugin / multi-feature PRs), single-owner stacked lanes on coupled hubs, tiered local/CI testing (`T0`/`T1`/`T2`), physical test isolation, and zero-ceremony execution. `AGENTS.md` ("Collaboration" and "Build and test") points here; sections 5–8 hold the build, test, machine-slot and baseline rules it cites.

Related: contract rules are in [CONTRACT-CHANGES.md](CONTRACT-CHANGES.md); package ownership is in [SSOT-MATRIX.md](../SSOT-MATRIX.md) and `.github/CODEOWNERS`; roadmap lane execution is in the [batch & lane runbook](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md) and [execution rules](../../specs/post-anticorruption-roadmap/reference/execution-rules.md); guardrails live in [tooling/gates/README.md](../../tooling/gates/README.md) and [scripts/gates/README.md](../../scripts/gates/README.md).

## 1. Mandatory Pre-Batch Slicing & Mode Evaluation (Step 0) & 4-Layer Parallel Model

### Step 0: Mandatory Pre-Batch Slicing & Mode Evaluation (Decision 86 — required before EVERY batch)

Before cutting any worktree or writing any code for a batch, inspect live `origin/main` and record four checks:

1. **Small-PR slicing check**: Can this batch be split further by **single plugin** (`1 plugin = 1 clean independent small PR`) or **single independent feature** (`1 feature = 1 clean independent small PR`)? Never take a mixed mega-batch and ship one giant PR.
2. **File-collision check**: Inspect real directories, hub files, and open PRs (`gh pr list --state open`) to separate 100% file-disjoint parallel small PRs from slices that share a coupled hub and must serialize/stack in one single-owner lane.
3. **Wave-0 unblock check**: Does this wave need a thin `<200`-line contract or hub-splitting PR first (`W0-F` / `W0-P` / `W0-S`) so downstream small PRs never collide?
4. **Mode & test-tier triage**: Assign each slice its exact development mode (`Mode S / L / P / C`, first match wins) and verification tier (`T0 / T1 / T2`):
   - **Touches `C-01..C-12`, `packages/storage`, `packages/kernel`, `@prologue/sdk` swap, quiet cross-package structural refactors (`62-4B-2`), CI/guardrails, or release?** → **Mode C**
   - **Spans `>= 3` directory-disjoint plugins/features OR introduces shared cross-module contracts?** → **Mode P**
   - **Sequential focused small PRs inside 1 coupled hub lane (`plugin-studio/`, `coding/`, `assistant/*`, `ui-host/mainline/attention`, `apps/desktop/src-tauri` wiring, `home-backup.ts`) OR depends on an unmerged upstream branch?** → **Mode L**
   - **Single-plugin upgrade, single independent small feature, bugfix, or copy tweak with no hub/contract change?** → **Mode S**

| Mode | When to use | Execution & testing workflow |
| --- | --- | --- |
| **Mode S · Independent Small PR** | Single-plugin upgrade, single independent small feature, bugfix, or copy tweak; no hub or contract change | 1 short-lived session, 1 worktree (`pnpm worktree:new`), 1 clean independent small PR; T0 coding loop → single T1 → fast single-pass review → Merge Queue batching. **No Swarm, no heavy design doc, no `full-suite`.** |
| **Mode L · Single-Owner Hub / Stacked Small PRs** | Sequential focused small PRs inside 1 coupled hub lane, or work depending on an unmerged upstream branch | Single owner per coupled hub; keep each PR focused on 1 responsibility and stack cleanly (`pnpm worktree:new <b> --from lane/<a>`); **never edit the same coupled hub concurrently across sessions, and never bundle unrelated features into one giant PR**. T0 loop → single T1 per PR → single-pass review. |
| **Mode P · Wide Parallel Wave 0 + Per-Plugin / Per-Feature Small PRs** | `>= 3` directory-disjoint plugins or independent features (e.g., 19 built-in plugins = 19 small PRs), or new shared cross-module contracts | Thin `<200`-line Wave 0 contract/hub-splitting PR first → parallel file-disjoint small PRs (writer subagents welcome) + Hub Ownership Lock (section 2) → independent T0/T1 + Merge Queue batching (`min=3, max=5` + `test-selection`) → non-blocking stage gate integration (`57`/`76`/`90`). **Never sweep 15–20 plugins in 1 mega-PR.** |
| **Mode C · Core / Security / Engine Swap / Quiet Refactor** | `C-01..C-12` boundaries, `packages/storage`, `packages/kernel`, `@prologue/sdk` swap, quiet structural refactor (`62-4B-2`), CI/guardrails, or release | Exclusive single-writer, user red-line approval upfront, real refusal tests, independent verifier, T2 `full-suite` for engine swaps, **zero unrelated product edits mixed in**. |

### The 4-Layer Parallel Operating Model (Mode P)

Do not serialize unrelated work, and do not gamble on unagreed interfaces ("swapping tires at highway speed"). Large parallel work flows through four clean layers:

1. **Wave 0 · Contract Freeze (thin pure interfaces, zero business logic)**: Freeze shared TypeScript types, Manifest schemas, Slot declarations, and action signatures first in 1–2 thin contract PRs. Run zero-code prototypes and audits in parallel during Wave 0.
2. **Wave 1..N · File-Disjoint Parallel Lanes**: Once contracts freeze, downstream lanes run concurrently in isolated worktrees with disjoint write directories (e.g., `plugins/native/<x>/`, `horizontal/<svc>/`). Parallel business/plugin lanes **never casually edit hub files** (section 2), eliminating rebase loops and merge-queue evictions.
3. **Stacked Branches over Idle Waiting**: If Lane B genuinely needs an unmerged contract or base from Lane A, branch Lane B directly from Lane A and keep coding immediately — never sit idle polling `gh pr checks`:

   ```sh
   git worktree add -b lane/<lane-b> .claude/worktrees/<lane-b> lane/<lane-a>
   ```

   Once Lane A merges, sync Lane B once with `git merge origin/main` before opening/queuing its PR.
4. **Stage Integration Gates (`57` / `76` / `90`)**: Sibling specialists decouple through Wave 0 contracts instead of waiting on each other's implementation PRs. Cross-lane end-to-end integration and full-suite sweeps happen once at stage gates.

### Quick-start rules

- Check active PRs so you do not collide on a hub or directory: `git fetch -q origin main`, `git worktree list`, `gh pr list --state open`. (Manual double-entry on GitHub issue #1743 is retired under Decision 85; open/merged PRs and the automated panorama are the SSOT.)
- Always work in your own worktree, never in the main checkout. Prefer `pnpm worktree:new` (offline install + build-cache reuse so new worktrees start warm in seconds):

  ```sh
  pnpm worktree:new <name>                         # branches lane/<name> from origin/main
  pnpm worktree:new <lane-b> --from lane/<lane-a>  # stacked worktree off an unmerged lane
  pnpm worktree:new <name> --filter <pkg>          # also pre-builds the target package
  ```

  (Plain `git fetch -q origin main && git worktree add -b lane/<name> .claude/worktrees/<name> origin/main` still works when creating manually.)

- The main checkout often serves the real Home or holds uncommitted work. Never edit, reset, or overwrite anything there.
- The stash stack (`refs/stash`) is shared across all worktrees. Never use bare `git stash` / `git stash pop`; use a temporary commit on your branch.
- Keep lane briefs under 50 lines (frozen contract refs, exclusive write directories, ≤3 acceptance criteria). Do not write hundred-kilobyte coordination logs.
- Ask the user before pushing, opening a pull request, changing CI/guardrails, or releasing. Before pushing, run `git fetch origin main` and `pnpm secrets:check`.

### 1.1 Known trade-offs and mandatory guardrails

Speed comes with five explicit trade-offs; every lane must obey the matching hard guardrail:

| Known trade-off | Mandatory guardrail |
| --- | --- |
| **Delayed implicit regression (nightly net)** | The introducing lane fixes any nightly `main` failure within **1 working day** (or quarantines it with owner and `<= 30`-day expiry). Changes involving dynamic imports, string-built routes, or runtime reflection must explicitly run affected consumer tests at T1 rather than relying blindly on static `affected-tests`. |
| **Wave 0 contract blast radius** | Wave 0 PRs freeze only the minimal stable public outline (`< 200` lines of pure types/interfaces, carefully reviewed). Once parallel lanes start, evolve via **additive optional fields** — never casually rename or delete frozen fields mid-wave. |
| **Merge Queue batching (`min=3`, `HEADGREEN`, 5 min wait)** | Never sit idle polling during the 5-minute batch window — switch immediately to the next lane or stacked branch. If a batch bisects on failure, inspect your own failure log before requeuing. Urgent `main`-red or security hotfixes may ask an admin to temporarily lower `min_entries_to_merge` to `1`. |
| **Small-PR focus & commit discipline** | Keep every PR scoped to **1 plugin or 1 independent feature** (never a multi-plugin or multi-feature mega-PR), structured as clean ordered commits (data/contract → logic → UI → isolated tests) so single-pass review verifies the 3 hard blockers quickly. |
| **Brittle-test anti-slippage** | Only modify or delete white-box brittle tests (hardcoded localized copy, exact counts, private DOM, pointless full-host boots). **Never weaken or delete `C-01..C-12` refusal assertions or public contract tests**, and explicitly list every modified/deleted brittle test and rationale in the PR body for review. |

## 2. Hub files (Strict Ownership Lock)

A hub is an aggregate file touched by multiple lines of work. **Decision 85 Hub Ownership Lock**: hub files may only be edited inside dedicated **Contract / Foundation PRs**. Parallel plugin or business lanes are forbidden from casually touching hub files.

| Kind | Files |
| --- | --- |
| Workbench aggregation (`apps/workbench/src/`) | `renderer.ts`, `immersive-shell.ts`, `page-assets.ts`, `ui-composition.ts`, `shell-page-renderer.ts`, `document-shell.ts`, `scripts/client/initialization.ts`, `scripts/client/plugin-workbench.ts` |
| Host aggregation (`apps/local-host/src/`) | `web-request.ts` (route dispatch), `web-catalog.ts`, `project-host.ts`, `project-plugins.ts` (project plugin supervisor; not edited for new plugins, but a change affects every project plugin) |
| Generated registries | `apps/workbench/src/builtin-plugins.ts`, `apps/local-host/src/plugin-registry.generated.ts` and the built-in plugin dependencies in the three `package.json` files: regenerate with `node scripts/generate-plugin-registry.mjs`, never hand-merge |
| Public contracts (`packages/contracts/src/`) | `platform/plugin.ts` and its neighbours, `platform/actions.ts`, `platform/dom-events.ts`, `services/agent-host.ts`, `services/assistant.ts` |
| Registration and CI | `scripts/workspace-packages.mjs`, `scripts/package-owners.mjs`, the root `package.json` and `pnpm-lock.yaml`, `.github/workflows/`, `tests/ci-product-subset.txt`, `tests/quarantine.json` |
| Docs and Skills | `AGENTS.md`, `DESIGN.md`, `docs/SSOT-MATRIX.md`, `skills/*/SKILL.md`, `specs/README.md`, `specs/BACKLOG.md` |

Rules when a Contract / Foundation PR must edit a hub:

1. Check open PRs touching that hub first:

   ```sh
   gh pr list --state open --json number,title,files \
     --jq '.[] | select(any(.files[]; .path == "apps/local-host/src/web-request.ts")) | "#\(.number) \(.title)"'
   ```

2. Add only your own lines in your own place. Never reorder, rename, or reformat in passing.
3. On a conflict, keep both sides' entries and run `pnpm boundary:check` and `pnpm health:check`.
4. Changes to guardrail scripts, `tooling/gates/` or `.github/workflows/` require user approval first (`AGENTS.md`, "Collaboration") and belong in their own dedicated infrastructure PR.
5. If you rename or delete a test listed in `tests/ci-product-subset.txt`, update that file in the same PR.

### 2.1 Conflicts in generated files and JSON dictionaries

- `locales/**/*.json`: keep both sides' keys; verify with `pnpm health:check` (8 guardrails in `scripts/check-health-gates.mjs`).
- Built-in plugin registries (`apps/workbench/src/builtin-plugins.ts`, `apps/local-host/src/plugin-registry.generated.ts`, and built-in plugin dependencies in the three `package.json` files): run `node scripts/generate-plugin-registry.mjs`, never hand-merge.
- `package.json` and `pnpm-lock.yaml`: let `pnpm` manage them.

## 3. Merging

- **Sync by merging, not rebasing.** Bring `origin/main` into a branch with `git merge origin/main`, build once, and run T1 targeted checks only if shared code changed.
- **Single-pass focused review before queuing.** Run one focused review pass on the finalized PR head checking the seven blocking criteria whose single source is [`batch-runbook.md` §6](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md) (① `C-01..C-12` hard security boundaries, ② three-question runtime-restriction admission, ③ single-chain `UnifiedPermissionService`, ④ non-interference and zero plugin hardcoding, ⑤ hub-file / frozen-contract / package boundaries, ⑥ functional closure with zero dead code, ⑦ test hygiene and no false-green CI, including the [test three don'ts](CODE-QUALITY-AND-ANTICORRUPTION.md#test-three-donts)). Do not bounce PRs back and forth for stylistic nitpicks.
- **Tiered full-suite policy (Decision 85).** Routine feature, plugin, and specialist PRs **do not** run the **14-shard** `full-suite` workflow (section 7; ratified at 14 CI shards + 62 core E2E tests). Changes to the shared core (`packages/contracts`, `packages/kernel`, `packages/plugin-sdk`, `packages/plugin-runtime`, `horizontal/agent-host`, `modules/`, the `apps/local-host` assembly and the `apps/workbench` shell) run the full suite only when swapping core engines (`packages/storage`, `packages/kernel`, `@prologue/sdk`), at stage gates (`57`/`76`/`90`), or via the nightly `main` run (when run, it may be no redder than `main`, [decision 44](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-44)). Linux security shards enforce a hard Chrome preflight and `--fail-on-all-skipped` so missing browsers or silently skipped suites never turn green.
- **Scoped merge queue & batching.** Under Decision 85, `merge_group` in `.github/workflows/ci.yml` honors `test-selection` (`none` skips, `some` runs only affected shards/files, `whole` or selector faults fail closed to complete shards). Queue green PRs with `gh pr merge <number> --squash` and let the merge queue batch non-conflicting PRs together.
- **No CI polling loops.** Never run foreground `sleep` + `gh pr checks` loops. After queuing or opening a PR, move directly to the next lane or stacked branch.
- **Dequeued.** Timing flake → requeue directly. Conflict from another merge → `git merge origin/main`, resolve, run T1 once, requeue. Introduced regression → fix before requeuing.
- **Curated product subset (`≤ 80` files) and quarantine.** `tests/ci-product-subset.txt` holds a curated high-signal set (`≤ 80` files: `tests/i18n.test.ts`, 3–5 golden browser smokes, and fast core/per-vertical contract tests). Flaky entries go into `tests/quarantine.json` with owner and expiry.
- **Nightly full suite on `main`.** Runs every file nightly without early bail. Failures are owned by the introducing lane and fixed within one working day or quarantined with owner and expiry.

## 4. Pull request size and per-plugin / per-feature small PR slicing (Decision 86)

- **1 plugin = 1 clean independent small PR; 1 independent feature = 1 clean independent small PR.** With Merge Queue batching (`min=3, max=5`) and scoped `merge_group` `test-selection` active, independent small PRs merge fast with minimal review load and near-zero blast radius.
- **Mega multi-plugin / multi-feature PRs are forbidden.** Never sweep 15–20 plugins in one PR (e.g., 19-plugin foundation upgrades and `SRV-2-B`/`5-A`/`6-B` run as 1 small PR per plugin), never mix cross-package structural refactors with runtime features (`62-4B-1` vs `62-4B-2`), and never bundle Rust + TS + CI guardrails into one PR (`127-4a/4b/4c`).
- **Coupled hubs stay sequential/stacked inside one single-owner lane.** Work touching a shared coupled hub (`horizontal/plugin-studio/`, `plugins/native/coding/`, `apps/local-host/src/assistant/*`, `packages/ui-host` + `mainline` + `attention`, `apps/desktop/src-tauri` wiring, `apps/local-host/src/home-backup.ts`) is still split into single-responsibility small PRs, stacked cleanly inside one owner lane (`pnpm worktree:new <b> --from lane/<a>`) so concurrent PRs never collide.
- **No aimless tail follow-up / quick-fix PRs.** Unless `main` is red or a `C-01..C-12` security defect exists, minor fixes, copy tweaks, and non-blocking review comments stay inside the current small PR rather than spawning extra tail PRs.

## 5. Builds, tests and the machine slot

Follow the strict **three-tier testing discipline (`T0` / `T1` / `T2`)** to eliminate wasted local builds and test runs:

| Tier | When | Exact Commands | Budget | Forbidden |
| --- | --- | --- | --- | --- |
| **T0 · Inner coding loop** | Editing & debugging | `pnpm --filter <pkg> run build` (or `pnpm --filter <pkg> exec tsc --noEmit`) + `node --test <single-unit-test>` (or `node scripts/run-tests.mjs` on 1–3 non-browser unit files, which bypasses the global slot) | **2–10 s** | Full `pnpm build`, `scripts/affected-tests.mjs`, `pnpm health:check`, multi-file suites |
| **T1 · Pre-review handoff** | Once per finalized PR (and once after batching review fixes) | `pnpm build` + `node scripts/affected-tests.mjs --run` + `pnpm health:check` + `pnpm boundary:check` + `pnpm secrets:check` | **2–3 min** | Re-running T1 after every tiny edit |
| **T2 · Full suite** | Nightly `main`, stage gates (`57`/`76`/`90`), or core engine swaps (`storage`/`kernel`/`@prologue/sdk`) | `.github/workflows/full-suite.yml` (CI only, never locally) | Async / gate | Adding `full-suite` label to routine PRs |

- **Incremental & single-package builds.** Write `pnpm --filter <package> run build` (`--filter` before `run`) during T0. Full `pnpm build` is incremental via `node_modules/.cache/molis-work-build/`; run it only at T1.
- **Build before testing.** Tests import compiled `dist/` outputs; always build the touched package before running its test.
- **The machine slot (`scripts/machine-slot.mjs`).** Heavy local commands (full builds, multi-file suites, browser tests, health checks) share a machine-wide FIFO across worktrees. Under Decision 85:
  - **Default capacity is sized from the machine**: one slot per 2 cores and per 4 GB of memory, whichever is fewer, kept within 2–6 (a 10-core, 16 GB Mac gets 4). While the operating system reports memory pressure (macOS warn/critical, Linux under 15% available) it drops back to 2, and nobody new starts until the holders fit; running jobs are never stopped. `MOLIS_WORK_SLOTS` or `node scripts/machine-slot.mjs capacity <n>` set an exact number instead, without the pressure check.
  - **`node scripts/machine-slot.mjs status`** lists every holder with how long it has held its slot, everyone waiting, and where the capacity came from; a waiting run prints the same.
  - **`pnpm t1` takes one slot for all its steps** (build, affected tests, health, boundary, lint, secrets) instead of queuing again before each. `node scripts/affected-tests.mjs --run` of unit tests waits for its slot rather than refusing while another checkout builds or tests; browser runs (and runs with `MOLIS_WORK_SLOT=off`) still refuse a busy machine.
  - **T0 lightweight runs skip the queue, a few at a time**: `node scripts/run-tests.mjs <1..3 unit files>` never queues behind builds in other worktrees while its checkout has fewer than 2 such runs going (and the machine fewer than one per core). A further one at the same moment, such as a loop starting single files in parallel, waits for a heavy slot instead, so many light runs cannot add up to an unqueued heavy batch. `status` lists the light runs too.
  - **Local runs longer than 30 minutes are refused before they queue**: `run-tests.mjs` estimates the run from this checkout's recorded durations (else the CI shard weights) and, outside CI, refuses one expected to hold a slot more than 30 minutes, since every other checkout waits that long. Run what the change needs (`affected-tests.mjs --run`), leave the full suite to CI (section 7), or pass `--allow-long` when a long local run is really meant.
  - One checkout still never holds two heavy slots at once, so a build and a heavy test in the same worktree never race on `dist/`.
- **Stop processes by pid only.** Never use `pkill`, `killall`, or pattern kills that can terminate another worktree's run.

### 5.1 Subagents and concurrent agents

- **Parallel writer subagents allowed on disjoint plugins/features (Decisions 85 & 86, superseding Decision 34).** Spawn parallel writer subagents on **non-overlapping plugins or independent feature directories** — each outputting its own clean independent small PR (batched 3–5 by Merge Queue) rather than bundling unrelated plugins into one mega-PR.
- **No full suite locally or inside a subagent.** Subagents execute **T0 only** (single-package build + single-file unit test); the lane owner runs **T1 once** before opening the PR.
- **Zero cross-session coordination spam.** Because lanes own disjoint directories and never touch hub files casually, avoid multi-session message ping-pong (`SendMessage` scheduling loops).
- **Session-length hygiene by role (Coordinator vs. Writer).** Writer/lane sessions stay short, own one focused small PR, and close once the PR is merged or queued. The Coordinator session stays persistent across waves by staying thin — keep only concise status summaries and `#seq` references (never dump whole files or multi-hundred-line test logs inline) and run `/compact` at wave boundaries.
- **Stop only your own processes, by pid** (section 5).

### 5.2 Periodic efficiency self-check (`pnpm dev:efficiency`)

Run `pnpm dev:efficiency` (`scripts/dev-efficiency-audit.mjs`, non-blocking, `<1 s`, zero external dependencies) at three checkpoints to keep non-dev token and wall-clock overhead below 30%:

1. **Mid-session pulse (every ~30 min / ~25 tool calls, or after 2 consecutive test/CI failures):** run `pnpm dev:efficiency --hours 4` and inspect the 6 red flags (`TEST_SPAM`, `BUILD_SPAM`, `CI_POLL_LOOP`, `GIT_CHURN`, `COORD_SPAM`, `NON_DEV_RATIO_HIGH > 40%`). If any flag fires, stop and fix the workflow leak immediately (switch to T0 single-file `node --test`, use `createIsolatedPluginHarness`, stack a branch instead of polling CI, or fix/delete a brittle test).
2. **Pre-PR handoff (T1):** run `pnpm dev:efficiency --hours 24` once alongside T1 checks and record any red flags or corrective actions in the PR description.
3. **Weekly / Stage Gate (`57` / `76` / `90`):** run `pnpm dev:efficiency --hours 168` to verify non-dev overhead stays `< 30%` across the wave.

## 6. What to run & zero cross-breakage test isolation

### Physical test isolation (preventing "edit A breaks B")

1. **Default to in-memory isolated host (`createIsolatedPluginHarness`).** New plugin and module unit tests must use `createIsolatedPluginHarness` from `@molis-ai/molis-work-test-kit`, which boots in `<5 ms` with **zero unrelated built-in plugins mounted** and throws `ISOLATED_HOST_CROSS_PLUGIN_DENIED` on accidental cross-plugin calls. Never boot the full `local-host` + 20 built-in plugins for a single-plugin unit test.
2. **No cross-plugin or brittle white-box assertions.** Plugin A's tests must never assert Plugin B's presence, total built-in plugin counts, exact localized copy strings, or private CSS/DOM internals. Golden E2E tests locate elements via `data-testid` or ARIA roles with zero `≥500 ms` sleeps.
3. **Boy Scout legacy-test migration & anti-slippage brittle-test rule.** Whenever a post-113 lane edits a plugin, migrate that plugin's heavy full-host unit tests to `createIsolatedPluginHarness` and remove duplicates. When a clean domain change breaks an unrelated test, inspect the failing test first: only modify or delete **brittle white-box tests** (hardcoded localized copy, exact built-in counts, private CSS/DOM internals, or needless full-host boots) — **never weaken or delete `C-01..C-12` refusal assertions or public contract tests**, and always list every modified/deleted brittle test with its rationale in the PR description for reviewer verification.

| What changed | What to run |
| --- | --- |
| A package's source (T0 coding loop) | Single-package build + that package's unit test (`node --test`), using `createIsolatedPluginHarness` for plugins |
| A finalized lane PR (T1 handoff) | `pnpm build`, `node scripts/affected-tests.mjs --run`, `pnpm health:check`, `pnpm boundary:check`, `pnpm secrets:check` |
| UI text or a language file | `tests/i18n.test.ts` and `pnpm health:check` |
| UI / browser flow | Only the affected golden browser E2E file(s) |
| Model calls, prompts, Skills or dynamic context assembly | The prompt/agent unit tests and matching `C-01..C-12` security tests (see [skills/molis-prologue-ai/SKILL.md](../../skills/molis-prologue-ai/SKILL.md)) |
| Shared core (contracts, kernel, plugin-sdk, plugin-runtime, horizontal/agent-host, modules), the local-host assembly or the workbench shell, storage, changes across eight or more packages, deleting a large block of old code, or related tests failing unexpectedly after a merge | Targeted T1 on routine PRs; full suite in CI (section 7) on core engine swaps (`storage`/`kernel`/`@prologue/sdk`) and stage gates |
| The end of a stage (`57`, `76`, `90`) | The full suite in CI (section 7), once as stage evidence |

### 6.1 Picking tests: `scripts/affected-tests.mjs`

`scripts/affected-tests.mjs` maps git changes to targeted tests without ever launching the full suite:

```sh
node scripts/affected-tests.mjs                  # changes since merge-base with origin/main
node scripts/affected-tests.mjs <file>…          # explicit files
node scripts/affected-tests.mjs --explain        # why each test was selected
node scripts/affected-tests.mjs --run            # run selected non-browser tests (add --include-browser for E2E)
node scripts/affected-tests.mjs --list [--unit-only|--browser-only]
```

Never run `node scripts/run-tests.mjs $(node scripts/affected-tests.mjs --list …)`: an empty list invokes the entire suite. Always use `--run`.

Selection thresholds live in `scripts/affected-tests/rules.mjs` (checked by `tests/affected-tests.test.ts`). Under Decision 85, single-plugin `src/registration.ts` edits no longer flag full-suite and `packageSpan` is raised from 3 to 8 so normal multi-plugin lanes stay targeted.

## 7. The full suite in CI

The full suite runs only in CI (`.github/workflows/full-suite.yml`, **14 shards** covering the full suite including **62** core E2E tests; Linux security shards enforce Chrome hard preflight + `--fail-on-all-skipped`), never locally. Local `pnpm health:check` runs **8** working-tree guardrails (`scripts/check-health-gates.mjs`). Under Decision 85 `full-suite.yml` runs:

- **nightly on `main`** (automatic regression net);
- **at stage gates (`57` / `76` / `90`)**;
- **on core engine swaps** (`packages/storage`, `packages/kernel`, `@prologue/sdk` upgrade) via the `full-suite` label or `workflow_dispatch`;
- **never on routine feature, plugin, or specialist PRs**.

On `integration/**` branches and nightly runs every shard completes so one red run lists every failure. Pushing a `batch/**` or `lane/**` branch does not trigger `full-suite`.

## 8. Isolating an unexpected failure

Compare against a clean `origin/main` baseline worktree when an unrelated test fails:

1. Check if the failure is a brittle white-box test (section 6) — if so, fix or delete the test cleanly.
2. Otherwise classify: product regression, intended contract change, environment, or timing flake.
3. Re-run the failing file alone in a clean worktree branched from `origin/main` before changing product code, then remove the baseline worktree immediately.

### 8.1 Tests red only on Linux CI

Reproduce Linux-only CI failures locally in Docker instead of pushing blind trial commits:

```sh
node scripts/linux-repro.mjs tests/<file>.e2e.test.ts [--test-name-pattern=…] [--rebuild]
```

Use `MOLIS_WORK_TEST_CPU_THROTTLE=3` for timing issues.

## 9. The Home storage lock and the real Home

- One Home has exactly one executing process at a time (`C-12`) via `<Home>/agent-runtime/.molis-runtime-owner.db`. Never point two services at the same Home.
- Tests and previews always use isolated temporary Homes (`MOLIS_WORK_HOME=<dir>`). Never point tests at `~/.molis-work`.
- Touching the running real Home requires user approval (`AGENTS.md`). Pre-release: zero legacy Home migration; delete and rebuild cleanly when requested.

## 10. Cleanup

Remove merged worktrees and local branches immediately so disk and `node_modules` do not pile up:

```sh
git worktree remove .claude/worktrees/<dir>
git branch -d <branch>
git worktree prune
```

Shut down any preview server or Chrome process you started by pid.

## 11. The vendored Prologue SDK

- Only `horizontal/agent-host` depends on `@prologue/sdk`. `vendor/prologue-sdk/` holds only the active `.tgz`, `.sha256`, and `.provenance.json` (checked by `pnpm health:check`).
- Upgrades pin a named commit on upstream `main` in one dedicated PR after user approval, with no unrelated product work mixed in.
