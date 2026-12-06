# Parallel development: sessions, worktrees and subagents

Status: current. Several sessions (people and agents), many worktrees and several open pull requests change this repository on the same machine at the same time. This document says how they stay out of each other's way: starting work, touching hub files, building and testing on a shared machine, merging and cleaning up. `AGENTS.md` ("Collaboration" and "Build and test") points here; sections 5–8 hold the build, test, machine-slot and baseline rules it cites.

Related: how a contract changes is in [CONTRACT-CHANGES.md](CONTRACT-CHANGES.md); who owns each package is in the ownership column of [SSOT-MATRIX.md](../SSOT-MATRIX.md) and in `.github/CODEOWNERS`; how a roadmap batch runs from start to merge is in the [batch runbook](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md) and the [development workflow](../../specs/post-anticorruption-roadmap/reference/development-workflow.md). What the gates measure and how is in [tooling/gates/README.md](../../tooling/gates/README.md) and [scripts/gates/README.md](../../scripts/gates/README.md); this document does not repeat gate names or numbers.

## 1. Before you start

- See what others are doing: `git fetch -q origin main`, `git worktree list`, `gh pr list --state open`. Roadmap batches also record who is working on what on the claim board (GitHub issue #1743); check both.
- Work in your own worktree, never in the main checkout. Branch from the latest `origin/main`, not from another branch or an old one:

  ```sh
  git fetch -q origin main
  git worktree add -b <branch> .claude/worktrees/<dir> origin/main
  ```

- The main checkout often serves the real Home and often holds other sessions' uncommitted changes. Do not edit, reset or overwrite anything there; commit only your own work.
- The stash stack is shared by the main checkout and every worktree (it lives in the repository-wide `refs/stash`). Do not use a bare `git stash` / `git stash pop`; set work aside with a temporary commit.
- Ask the user before pushing, opening a pull request or releasing. Before a push, run `git fetch origin main` and then `pnpm secrets:check`. A wider authorization the user gives applies to that occasion only.
- One pull request, one topic. A roadmap batch counts as one topic and normally gets one pull request ([development workflow §8.4](../../specs/post-anticorruption-roadmap/reference/development-workflow.md#batch-grouping)); batch 113 is split by lane and wave instead ([its parallel plan](../../specs/post-anticorruption-roadmap/reference/batches/113.md#batch-113-parallel)). Because a batch opens its pull request only after testing, write the hub files and contract snapshots it touches on the claim board so that others can see them.

## 2. Hub files

A hub is an aggregate file that almost every line of work touches: registries, routing, public contracts, shared styles, root manifests, shared docs. Hubs are the main source of merge conflicts.

Most former hubs are now declarative: built-in plugins are listed by generated files, each plugin's translations live in its own `locales/<language>.json`, and new registrations go into the owning package. What remains:

| Kind | Files |
| --- | --- |
| Workbench aggregation (`apps/workbench/src/`) | `renderer.ts`, `immersive-shell.ts`, `page-assets.ts`, `ui-composition.ts`, `shell-page-renderer.ts`, `document-shell.ts`, `scripts/client/initialization.ts`, `scripts/client/plugin-workbench.ts` |
| Host aggregation (`apps/local-host/src/`) | `web-request.ts` (route dispatch), `web-catalog.ts`, `project-host.ts`, `project-plugins.ts` (project plugin supervisor; not edited for new plugins, but a change affects every project plugin) |
| Generated registries | `apps/workbench/src/builtin-plugins.ts`, `apps/local-host/src/plugin-registry.generated.ts` and the built-in plugin dependencies in the three `package.json` files: regenerate with `node scripts/generate-plugin-registry.mjs`, never hand-merge |
| Public contracts (`packages/contracts/src/`) | `platform/plugin.ts` and its neighbours, `platform/actions.ts`, `platform/dom-events.ts`, `services/agent-host.ts`, `services/assistant.ts`; generated snapshots under `tooling/gates/api/` |
| Registration and CI | `scripts/workspace-packages.mjs`, `scripts/package-owners.mjs`, the root `package.json` and `pnpm-lock.yaml`, `.github/workflows/`, `tests/ci-product-subset.txt`, `tests/quarantine.json` |
| Docs and Skills | `AGENTS.md`, `DESIGN.md`, `docs/SSOT-MATRIX.md`, `skills/*/SKILL.md`, `specs/README.md`, `specs/BACKLOG.md` |

Rules for hubs:

1. Before you touch one, check whether an open pull request touches it too:

   ```sh
   gh pr list --state open --json number,title,files \
     --jq '.[] | select(any(.files[]; .path == "apps/local-host/src/web-request.ts")) | "#\(.number) \(.title)"'
   ```

2. Add only your own lines, in your own place. Do not reorder, rename or reformat in passing; that kind of change is a separate pull request with no logic in it.
3. When resolving a conflict keep both sides' entries; never take "mine" or "theirs" for a whole block. Afterwards run `pnpm boundary:check` and `pnpm health:check`. Generated snapshots and the JSON dictionaries are handled by merge drivers (section 2.1).
4. When two pull requests change the same hub, the one ready first merges first; the other syncs with `main` and reruns the related tests, even when the text did not conflict.
5. Changes to gate scripts, `tooling/gates/`, gate limits or CI workflows need the user's approval first (`AGENTS.md`, "Collaboration"). Keep them in their own pull request, or, inside a roadmap batch, in their own commit with a separate "gate changes" heading in the description. Gates only get stricter; see [tooling/gates/README.md](../../tooling/gates/README.md).
6. A test listed in `tests/ci-product-subset.txt` that you rename or delete is changed in that file in the same pull request; when resolving a conflict there, keep both sides' lines.

### 2.1 Merge drivers for generated files and JSON dictionaries

The root `.gitattributes` assigns two merge drivers (implemented in `scripts/merge-drivers/`) to the files that conflict most:

| Driver | Files | How it merges |
| --- | --- | --- |
| `molis-json` | every `locales/**/*.json`, `tests/fixtures/goals-page-golden/golden.json` | Three-way merge by key: different keys changed on each side merge cleanly; one key given different values on each side is a conflict, and the driver falls back to git's line merge with conflict markers. Arrays changed on both sides conflict. Formatting is preserved. |
| `molis-snapshot` | `tooling/gates/api/**` | Takes the incoming side, records the path in this worktree's regeneration list and prints a reminder. The file is stale until you regenerate it. |

After merging `origin/main` into your branch:

```sh
pnpm merge:regenerate                                # run the generators the list needs, then clear the list
node scripts/regenerate-after-merge.mjs --dry-run    # show what would run
node scripts/regenerate-after-merge.mjs --all        # run every generator regardless of the list (when unsure)
```

Review the regenerated diff and commit it (use `git merge --no-commit` if you want it in the merge commit). Forgetting is caught: `pnpm health:check` fails while a snapshot differs from the source.

`pnpm install` registers the drivers through the root `prepare` script (`scripts/setup-merge-drivers.mjs`; `--check` reports whether they are registered). Any driver error falls back to git's plain line merge, and a worktree that does not have the driver scripts yet merges exactly as without drivers. The drivers run scripts from the current checkout, so merge only in a checkout you trust.

Not handled by drivers: `package.json` and `pnpm-lock.yaml` (pnpm manages them); gate numbers, which are measured against the merge-base rather than stored.

## 3. Merging

- **Sync by merging, not rebasing.** Bring `origin/main` into a branch with `git merge origin/main`, then build once and run `pnpm merge:regenerate`. Roadmap batch branches sync daily while in development and, once their pull request is open, only when needed (conflict, dequeued, before queuing); see the [batch runbook](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md) section 4.
- **Before queuing.** Every blocking review finding is fixed or explicitly waived. Changes to the shared core (`packages/contracts`, `packages/kernel`, `packages/plugin-sdk`, `packages/plugin-runtime`, `horizontal/agent-host`, `modules/`, the `apps/local-host` assembly and the `apps/workbench` shell) run the full suite (section 7) on the final head; the run may be no redder than `main`: the only allowed failures are files listed in the open "nightly full suite on main is red" issue and entries in `tests/quarantine.json` with an owner and expiry, each named in the pull request ([decision 44](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-44)). A follow-up run after merging does not replace this.
- **Merge queue.** When CI is green, queue with `gh pr merge <number> --squash`. The queue builds the pull request on top of `main` and the entries ahead of it and merges when the required checks pass there; a failing entry leaves the queue without affecting the others. A pull request that conflicts with another still resolves its own conflict first. Which jobs run in the queue, on pull requests and on `main`, and which check branch protection requires, are defined in `.github/workflows/ci.yml`; do not rely on a job list copied elsewhere.
- **Dequeued.** Look at which job and file failed. A timing flake (listed as flaky in the job summary, or unrelated and green on rerun) can be queued again; a real conflict or gate failure caused by another merge is fixed after syncing `main`; a regression you introduced is fixed before queuing again.
- **Reviews.** Branch protection does not require approvals. `.github/CODEOWNERS` requests reviewers; who reviews what is in the ownership column of [SSOT-MATRIX.md](../SSOT-MATRIX.md). Roadmap batches follow the review steps of the batch runbook.
- **Description.** Fill in `.github/pull_request_template.md`, including verification results, API snapshot impact and the contract checks.
- **Product subset and quarantine.** CI runs a stable subset of product tests listed in `tests/ci-product-subset.txt`; add a new test there when it is fast, stable on Linux and follows a user path. When a job is red, a regression is fixed; an intermittent failure goes into `tests/quarantine.json` with an owner and an expiry date. Never skip, loosen or delete an assertion, and never remove a line from the subset to get green ([PACKAGE-BOUNDARIES.md](PACKAGE-BOUNDARIES.md), product subset job).
- **Nightly full suite on main.** It runs every file without stopping early. When it is red, an issue lists the failing files and the pull requests merged since the last green run; the batch that introduced a failure fixes it within one working day or quarantines it with an owner and expiry. The first green nightly run closes the issue.

## 4. Pull request size

Guidance, not a gate:

- Aim for one topic and roughly 50 files at most. A roadmap batch is not bound by this: one pull request per batch, one group of commits per item, the description split by item. Exceptions that can be explained as a block: mechanical renames, deleting a whole block of old code, generated files. Explain in the description when something cannot be split.
- Split order: contracts and extension points, then host and kernel, then plugins, then UI, then docs. Keep deleting old code and adding new code apart where you can; mechanical changes (renames, formatting) go alone.
- For a large requirement, list the pull request sequence and each slice's acceptance in `specs/<task>/spec.md` first.

## 5. Builds, tests and the machine slot

- **Incremental build.** `pnpm build` rebuilds only packages whose inputs changed (tracked files of the package, the root lockfile and `tsconfig*.json`, the Node major version, plus the inputs of the workspace packages it depends on), in dependency order. Records live in `node_modules/.cache/molis-work-build/` of the checkout. When a build reads files outside its package that it did not declare, use `pnpm build:clean` for a full rebuild. CI always builds from scratch.
- **Single package.** Write `pnpm --filter <package> run build`, with `--filter` before `run`. `pnpm run build --filter …` passes the flag to the root build and cleans every package.
- **Build before testing.** After changing any `*/src`, `scripts` or `package.json`, run `pnpm build` before tests. Never build and test in the same checkout at the same time: a test reads the half-rebuilt, empty `dist` of a package being rebuilt.
- **The machine slot.** Heavy local work (whole builds, workspace build and clean, type checks, boundary checks, health checks, test batches including browser tests) takes a slot in one machine-wide FIFO shared by every checkout (`scripts/machine-slot.mjs`). The machine has one slot by default; `node scripts/machine-slot.mjs capacity <n>` raises it (`MOLIS_WORK_SLOTS` overrides). One checkout never holds two slots at once, so a build and a test in the same tree queue behind each other but do not block other checkouts. Nested commands share their parent's slot. `node scripts/machine-slot.mjs status` shows holders and waiters. When you run a heavy command that does not take a slot by itself (for example a single-package build), wrap it: `node scripts/machine-slot.mjs run build --label "<lane>" -- <command…>`.
- **Wait in the background.** Builds, browser tests and test batches may queue. Start them in the background (in Claude Code, `run_in_background`) and do other work until the completion notice; do not poll in a foreground `until … sleep` loop for your own job or someone else's.
- **Stop processes by pid only.** Record your own process with `$!`, or find it with `pgrep` filtered by your worktree's path, then `kill <pid>`. Never use `pkill`, `killall` or pattern kills: `pkill -f scripts/run-tests.mjs` also kills other worktrees' runs.
- **The test runner.** `node scripts/run-tests.mjs <file…>` queues for the slot and runs each named file in its own process with its own temporary `MOLIS_WORK_HOME` and secret store; locally one file at a time by default (`--jobs <n>`, `--browser-jobs <n>`; see the script header for every option). A single named file runs as one plain `node --test` process. Files that took longest last time start first. Failing files print their output and a command that reruns only them; `--verbose` prints everything. Do not run the runner with no arguments locally: that is the full suite (section 7).
- **During a full regression** in a checkout, do not change sources, scripts, any `package.json` or `skills/` there: install tests compare the sources with the build fingerprint, and copy `skills/` into the release layout. `docs/` and `specs/` may change. After changing anything the fingerprint covers, run a whole `pnpm build` before the full suite; a single-package build does not refresh the fingerprint.

### 5.1 Subagents and concurrent agents

Subagents and workflow agents follow every rule above. These are the places where they most often go wrong:

- **No full suite locally or in a subagent.** The full suite runs in CI (section 7). Locally run only targeted tests: the package README's must-run list, the tests you changed, the gates. Say so in both the implementation prompt and the review prompt, even if a plan says "full regression"; otherwise a reviewer flags it as missing and a fixing subagent starts the full suite.
- **Stop only your own processes, by pid** (section 5).
- **One targeted test batch at a time**, through `node scripts/run-tests.mjs <file…>`, which queues for the slot. A local workspace build compiles at most two packages at once by default.
- **Give each subagent effort and a model that fit the task**, a narrow scope and its own worktree or a clearly separate set of files. A subagent never commits, pushes or switches branches in a worktree another session is using unless told to.

## 6. What to run

Batch small changes, build once, and run the tests the batch touches. The full suite is for large changes.

| What changed | What to run |
| --- | --- |
| A package's source | The package README's must-run list (under "development requirements"), plus the tests that read or call it |
| UI text or a language file | `tests/i18n.test.ts`, `node scripts/gates/translations.mjs --missing` and `node scripts/audit-ui-copy.mjs --strict` |
| A route | Every test that reads that route |
| UI | The affected browser tests; light and dark screenshots at 1440, 1024 and 390 wide for the pull request template; for shared styles, skins, the shell or the bottom bar also `pnpm visual:compare` |
| Model calls, prompts, Skills or dynamic context assembly | The prompt and agent-definition tests and the matching security, cache and observation tests (see [skills/molis-prologue-ai/SKILL.md](../../skills/molis-prologue-ai/SKILL.md)) |
| Shared core (contracts, kernel, plugin-sdk, plugin-runtime, horizontal/agent-host, modules), the local-host assembly or the workbench shell, storage, changes across three or more packages, deleting a large block of old code, or related tests failing unexpectedly after a merge | The full suite in CI (section 7) |
| The end of a phase | The full suite in CI, as evidence for the phase |

A test process must not load one package both from its `src` and from its build (the package name or `dist`): `instanceof`, module-level caches and `AsyncLocalStorage` stop matching. After changing a package's exports, moving names or syncing `main`, `node scripts/test-imports.mjs --check` lists such tests and `node scripts/test-imports.mjs --write` rewrites them; `pnpm health:check` keeps this at zero.

Floor that does not change: CI passes on every pull request; build before testing; builds and browser tests are serialized by the slot; never skip, loosen or delete an assertion; classify a failure first (product regression, intended change, test defect, environment, timing) and compare against a clean baseline worktree (section 8).

### 6.1 Picking tests: `scripts/affected-tests.mjs`

The table above is implemented as a read-only script. It reads the git change set (or the files you name), the tests under `tests/` and the package READMEs, and prints the related tests, whether a full run is recommended and the checks to run beside them. It never starts the full suite.

```sh
node scripts/affected-tests.mjs                  # changes since the merge-base with origin/main: committed, staged, unstaged, untracked
node scripts/affected-tests.mjs <file>…          # the named files, as if changed in full
node scripts/affected-tests.mjs --explain        # why each test was selected
node scripts/affected-tests.mjs --run            # run the related non-browser tests; add --include-browser for browser tests
node scripts/affected-tests.mjs --list [--unit-only|--browser-only]
```

`pnpm test:affected` is the same as the first line. Fetch `origin/main` first; `--base <ref>` picks another base.

Never write `node scripts/run-tests.mjs $(node scripts/affected-tests.mjs --list …)`: with an empty list (only docs changed, or no test of that kind), `run-tests.mjs` receives no arguments and runs the whole suite. Use `--run`, which does nothing when nothing is selected.

How it selects, the limits that keep a selection from growing to hundreds of tests (`--wide` lifts them), and the conditions under which it recommends the full suite are documented in the script header and in `scripts/affected-tests/rules.mjs`; `tests/affected-tests.test.ts` checks them. In short, it recommends the full suite for the shared-core packages, the files of the local-host assembly and the workbench shell (`assemblyFiles` in `rules.mjs`), storage and schema changes, changes across three or more packages, and large deletions of old code; `--full` states it for the end of a phase or after an unexpected failure.

Known limits: it reads text, not runtime behaviour (paths built from strings, dynamic imports and environment variables are invisible); it does not follow reverse dependencies, so a change with wide reach should go to the full suite; renames are recognized only once both paths are staged (`git mv` or `git add -A`), otherwise they count as deletions and may trigger a full-suite recommendation. It does not replace CI.

## 7. The full suite in CI

The full suite runs in CI (`.github/workflows/full-suite.yml`), never locally in full. It spreads every file that `node scripts/run-tests.mjs` takes without arguments, browser files included, over many shards on Linux after one shared build. A file that fails is retried once; a file that passes on retry is reported as flaky and does not turn the run red. Each shard's summary lists the failing files and a command that reruns only them.

When it runs:

- on a pull request, once, when the `full-suite` label is added (later pushes do not rerun it; remove and add the label, or run `gh workflow run full-suite.yml --ref <branch>`);
- on a push to an `integration/**` branch;
- nightly on `main`;
- by hand from the Actions page, optionally with `only_files` to rerun specific files.

On ordinary pull requests a shard stops at the first file that fails twice and the other shards are cancelled. On `integration/**`, roadmap batch branches and the nightly run every shard runs every file, so one red run lists all failures. Pushing a `batch/**` branch does not trigger the suite.

When it is red, start with the first failure. After a fix, run it again on the new final commit. For a known transient failure in the same run while its build artifacts are still valid, `gh run rerun <run-id> --failed` reruns only the failed jobs; otherwise run the whole suite again.

Linux skips only whole files declared `// @requires-platform darwin`; mixed files run their applicable cases. Run macOS-only and native cases locally on a Mac when you touch them. `node scripts/test-inventory.mjs` lists every file's collections and platform hints without running anything. Shard weights are refreshed from successful runs with `node scripts/ci-shard-weights.mjs <run-id> --write`.

**Integration branches.** When several pull requests change the shared core, one full run per pull request is expensive and does not show the combination. Instead:

1. Create an integration worktree and branch `integration/batch-<month-day><letter>` and merge the pull requests' branches into it.
2. Build once; run `pnpm boundary:check`, `node scripts/check-health-gates.mjs --base origin/main` and the type checks, then the related tests; push and let CI run the full suite.
3. Compare failures with a clean baseline (section 8). A failure that belongs to one pull request is fixed on that pull request's branch and merged into the integration branch again; never fix directly on the integration branch.
4. When the full suite passes, each pull request still merges on its own, with its own CI, and links the integration result. The integration branch is never merged into `main`.
5. Delete the integration worktree and branch afterwards (section 10).

A roadmap batch does not need this: its batch branch already is the integration branch.

## 8. Comparing against a baseline worktree

Decide whether a failure is yours by running the same files on a clean baseline, not by memory:

```sh
git worktree add --detach .claude/worktrees/baseline-<date> origin/main   # for an integration branch: its merge-base
cd .claude/worktrees/baseline-<date> && pnpm install --frozen-lockfile --offline && pnpm build
node scripts/run-tests.mjs <the files that failed on your side>
```

- Run only the files that failed on your side, never the baseline's full suite.
- Keep both outputs whole; do not grep them down to failure lines, or the cause is lost. To compare, take the test names that start with `✖ `, sort them and use `comm -23`.
- Investigate only the failures that are yours alone. Rule out load-related flakes by rerunning the file a few times on its own in the same tree.
- Change nothing in the baseline worktree and delete it when done.

### 8.1 Tests red only on Linux CI

CI runs on Ubuntu, which is slower than a development machine and has different fonts. When a test is red in CI and green locally, reproduce it in a local Linux container instead of guessing:

```sh
node scripts/linux-repro.mjs tests/<file>.e2e.test.ts [--test-name-pattern=…] [--rebuild]
```

- It needs Docker (Colima, OrbStack or Docker Desktop). The image (`scripts/linux-repro/Dockerfile`) carries CI's fonts, the pinned Node and a Chromium; the first run builds the image, clones, installs and builds, and later runs reuse them.
- The container tests a clone of this worktree's `HEAD`, so commit first; uncommitted changes are not in it. Add `--rebuild` after changing a package's `src` or the lockfile.
- Fonts and layout match CI; speed does not (the container is faster). For timing problems set `MOLIS_WORK_TEST_CPU_THROTTLE=3` to slow the page down three times; it also works directly on macOS.
- Time thresholds in tests are written as "budget on the development machine × this machine's slowdown" (`tests/fixtures/page-speed.ts`), and size thresholds from values measured in the page, never as fixed numbers from one machine.

## 9. The Home storage lock and the real Home

- One Home has exactly one executing process at a time (`C-12`). Before any business initialization the host takes an exclusive transaction on `<Home>/agent-runtime/.molis-runtime-owner.db` (`packages/storage/src/adapters/storage-owner.ts`, taken through `apps/local-host/src/home-storage-lifetime.ts`); the agent runtime borrows the same owner and releases it only after closing everything, and an idle host keeps holding it. A second host or offline command on the same Home gets `storage.owner.busy` (the agent side reports `agent.storage_busy`).
- So do not point two services at the same Home. The real Home (`~/.molis-work`) is used by long-running services on ports 4173, 4207 and 4208; take turns with them and never stop someone else's service. To find the holder: `lsof -nP | grep molis-runtime-owner.db`.
- Tests and previews use their own Home: `MOLIS_WORK_HOME=<dir>`, or `pnpm dev`, which starts the dev account environment with its own Home (see [CLI and development](../cli-and-development.md#local-login-test) for local sign-in with a test account; that environment uses a fixed port, so one Work process at a time). `scripts/run-tests.mjs` gives every file a temporary Home. To preview real data, use a copy of a Home, never `~/.molis-work` itself.
- Touching the running real Home needs the user's go-ahead (`AGENTS.md`, "Collaboration"). When the user asks to rebuild it, delete and rebuild it; in the pre-release phase there is no migration and no old Home is kept, and you do not ask whether to migrate one.

## 10. Cleanup

- After your pull request merges, delete your worktree and local branch:

  ```sh
  git worktree remove .claude/worktrees/<dir>   # refuses when there are uncommitted changes: find out whose they are first
  git branch -d <branch>                         # refuses when unmerged: do not force with -D
  git worktree prune
  ```

- Delete baseline worktrees, integration worktrees and integration branches as soon as you are done. Before deleting an integration or `wip/*` rescue branch, check that it holds no commit that exists only there.
- Clean only what is merged and clean. Leave other people's worktrees and branches alone unless the user has said otherwise.
- Worktrees are large (each has its own `node_modules` and `dist`); do not keep idle ones.
- Shut down the preview servers, browsers and Chrome debugging processes you started; do not leave ports occupied.

## 11. The vendored Prologue SDK

- Only `horizontal/agent-host` depends on `@prologue/sdk` (`AGENTS.md`). The package lives in `vendor/prologue-sdk/`, which holds only the package in use. Every `.tgz` under `vendor/` has a `.sha256` and a `.provenance.json`; `vendor/prologue-sdk/README.md` records where the current package came from, how to rebuild it and how it was verified. `pnpm health:check` checks the records against the tarball and caps how many packages the directory may hold.
- Molis Work depends only on a named commit on upstream `main`, never on a branch and never with patches on top. Changing the package needs the user's approval, is one pull request that contains the new package and its records, `pnpm-lock.yaml`, and the `horizontal/agent-host` adaptation and tests, with nothing else mixed in. The old package is recovered from Git history, not kept.
- When two lines of work need different upstream changes, land them in upstream `main` and build one package from that commit; do not carry two packages.

