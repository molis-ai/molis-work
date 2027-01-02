# Guardrails and their data (tooling/gates)

Status: current. Since `113-2` (decision 70) only checks that hold a `C-01..C-12` safety floor or prevent real, irreversible
damage may block a merge, plus the absolute syntax-tree lint rules of decision 89 ("Static checks"). Every one of them passes or fails on the working tree alone: there is no number that "may only go
down", no comparison with the merge-base, no baseline to update and no `--base`, `--update` or `--report` option. Quality rules
(length, counts, lint style, document shape, public API shape, page weight) live in the development requirements
(`docs/system/DEVELOPMENT-REQUIREMENTS.md`), the Skills (`skills/`) and the reviewers' prompts (`docs/prompts/`), and are judged
in review. The implementation of each check is described in [scripts/gates/README.md](../../scripts/gates/README.md); the
history of the retired gates is in [specs/archive/repository-anti-corruption](../../specs/archive/repository-anti-corruption/spec.md) §5a.

## The CI guardrails (2 standalone commands + 8 health guardrails)

Under [Decision 88](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-88) D13, the already-landed `110`/`111` G1–G5 gates (see [G1–G5](#g1-g5)) and the `confirm()`/`alert()`/`prompt()` static ban (`no-window-dialog` in `pnpm lint:ci`) are active merge-blocking gates, alongside the [91B-4 UI checks](#pane-and-document-checks). Under D15, `F-TEST-03` also forbids 1-argument and tautological-matcher `assert.throws`/`assert.rejects`, CI runs `cargo test --lib` on `server/`, and a scheduled test gets one attempt if root `package.json`'s `test:security` script targets it, either test column or backticked prose path of an `S-*.md` record cites it, or its filename matches `security-invariants-*.test.*` or `*-security*.test.*` (also `_security` / `.security`). The first failure counts in the product subset and the test pool. Under 2026-12-08 `A10`, `security-invariants.mjs` extracts test titles via AST and verifies code-column symbols exist (dead-export cleanup is one-off with no blocking dead-export gate).

| # | Guardrail | What it guards | Where it runs |
| --- | --- | --- | --- |
| 1 | Secret scan: no API key, token, private key, JWT or `secret = "…"` literal in the lines a change adds | C-02 (secrets stay isolated; only references travel) | `pnpm secrets:check` (`scripts/check-secrets.mjs`); CI step "No credentials in the commits this change adds" |
| 2 | Package boundaries: dependency direction and cycles (including `source-import-cycle` forbidding circular file imports inside `apps/local-host/src`, each package split out of it, `horizontal/sessions/src`, and `horizontal/agent-host/src`), no deep imports into another package, `node:sqlite` only (no `better-sqlite3`), plugin code kept off the Node built-ins it must reach through platform services, platform code that imports no plugin package, no production imports of `./testing` entries (`plugin-testing-entry-import`, `host-testing-entry-import`), the install-package self-check | C-10 (tiered extension processes by `local_access`, partitioned libraries, no npm lifecycle scripts), C-03/C-06 (plugins reach files and processes only through the platform's path checks and restricted execution), and the one-way package graph `AGENTS.md` requires | `pnpm boundary:check` (`scripts/check-package-boundaries.mjs`); CI step "Package boundaries" |
| 3 | Health 1 — Security invariants: every record under `docs/system/security-invariants/` names tests that exist, AST-extracted title fragments match, code-column symbols exist (A10), and the CI column names tests CI actually runs; every `tests/security-invariants-*.test.ts` is named by a record | C-01..C-12 (a floor with no test behind it is no floor) | `pnpm health:check` |
| 4 | Health 2 — Table owners: a table is read and written only by the package that creates it, except what `table-owners.json` lists | C-10 / C-12 (independent partition libraries; no second writer corrupting another owner's rows) | `pnpm health:check` |
| 5 | Health 3 — Plugin names in the platform: platform sources (`apps`, `packages`, `horizontal`, `modules`, `server`, plus desktop Rust production files `apps/desktop/**/*.rs` with comments and `#[cfg(test)]` items stripped; excluding release-distribution JSON config `apps/local-host/src/release-profiles.json` per decision Q5) name no plugin (per User 2026-12-06 approval #18, TS comments and generic HTML/VCS/PDF/UI/English bare words are ignored), and platform dictionaries (`apps/workbench/resources/locales/`, `horizontal/plugin-studio/locales/`, `modules/shelf/locales/`; excluding dev component-board samples under `catalog/` and `workbench.work-line-specimens.kind-todo`) name no native plugin, official-integration provider (`<prefix>.directory.name` / `<prefix>.connection.title`), or content pack (`<id>.title`) by its display name in that language (decision 97); exemptions are strictly value-based per language (`ORDINARY_DISPLAY_NAMES`, never by plugin directory ID) so distinctive ZH/JA/EN plugin display names (`差异对比`, `收件箱`/`Inbox`, `问题记录`/`Issue`, `演示稿`/`PPT`, `问卷`/`Forms`, `待办`/`Todo`/`ToDo`) stay strictly guarded. Every remaining entry is listed in `platform-plugin-names.json`, one line per file with its count and rationale/owner; lines are only ever deleted, never added (user 2026-12-05) | Decision 70's platform–plugin decoupling and decision 97's word ownership: the platform neither branches on a plugin nor names one in its own copy | `pnpm health:check` |
| 6 | Health 4 — Test import splits: no test process loads one package from both its source (`../P/src`) and its build (package name, `../P/dist`), absolute zero | Test evidence integrity: a split process tests a different module instance from the one the product runs | `pnpm health:check`; fix splits with `node scripts/test-imports.mjs --write` |
| 7 | Health 5 — Refusal assertions (`F-TEST-03`): no tracked test file across the workspace (excluding `specs/archive/`) writes a 1-argument `assert.throws`/`assert.rejects` (D15 ①), a 2-argument call whose second argument is a string or `undefined`, or a tautological matcher (`() => true`, `(_) => { return true; }`, `Boolean`, `Object`, `{}`, `/.*/`) | Refusal evidence integrity: an unchecked, bare-string, or tautological matcher accepts any error, so a refusal test passes for the wrong reason | `pnpm health:check`; fix matchers with `{ code: "…" }`, a non-trivial `RegExp`, an error class, or a predicate checking the error |
| 8 | Health 6 — Check plugin package declarations and prevent application dependencies on plugin source packages | A missing or foreign factory could ship the wrong implementation | `pnpm health:check` |
| 9 | Health 7 — Vendored packages: every `vendor/**/*.tgz` has a `.sha256` and `.provenance.json` that match the archive | Supply-chain integrity: an unrecorded vendored archive is code nobody can verify or rebuild | `pnpm health:check` |
| 10 | Health 8 — Interface words: every `t(…)` key exists for every declared language with the same arguments | Real damage: a missing word shows a raw key to the user | `pnpm health:check` |

`pnpm health:check` (`scripts/check-health-gates.mjs`) runs the 8 health guardrails (rows 3–10) in one pass and prints which passed. The
secret scan reads the commits of a change and the package boundaries need the test kit built, so they are their own commands;
in CI all of them are steps of the one `checks` job.

```sh
pnpm health:check                     # the 8 health guardrails (rows 3–10) on this working tree
node scripts/check-health-gates.mjs --root <dir>   # the same on another repository root (the guardrails' own tests use scratch repositories)
pnpm boundary:check                   # guardrail 2 (builds the test kit first)
git fetch origin main && pnpm secrets:check        # guardrail 1, every commit of the branch since its merge base with origin/main
```

Exit codes of `check-health-gates.mjs`: 0 passed, 1 a guardrail failed, 2 the command or the environment is unusable. A
failure names the guardrail, the file and line, and what to do; there is never a number to raise. Changing a guardrail or
CI is a red line: ask the user first (`AGENTS.md`, "Red Lines (Ask User First)").

<a id="g1-g5"></a>

## G1–G5: what keeps the unified partitions from coming apart

[Decision 66](../../specs/post-anticorruption-roadmap/reference/decisions.md#decision-66) approved five gates against the retired plugin kinds, and
decision 88 D13 keeps them merge-blocking. Each is held by a guardrail above or by a test on what the product really does, so there is no
script of its own, no count and no baseline. A pull request runs the tests its change selects (`scripts/affected-tests.mjs`,
decision 85), so each gate test is in the "Run after a change" list of every package that can break it: G2 in each built-in plugin's README,
G4 and G5 for publishing in `horizontal/placement`; a change to the Manifest contract, to storage or to the sync core selects the
full suite. Anything else meets them in the nightly full run. Weakening one of these tests is weakening the gate: ask the user first.

| Gate | What may not come back | Held by | CI job |
| --- | --- | --- | --- |
| G1 | Platform code or dictionaries that name a plugin | Health 3 (row 5) and the platform-to-plugin import rule of `pnpm boundary:check` (row 2) | `checks` |
| G2 | A second kind of plugin: always on, personal, hidden, dual, cross-project, or a built-in that asks to run in the Home | `tests/security-invariants-plugin-installations.test.ts` (`UPP-19`, `RAC-386`, S-34): the Manifest parser refuses each retired field, and every built-in plugin's Manifest is checked (the official connector drivers sit in the Home software layer by decision D3, `specs/archive/plugin-specials-demotion` P6). `tests/builtin-plugin-assembly-gate.test.ts` (`RAC-2650`) keeps the approved build-time exceptions empty and `packages/test-kit/tests/boundaries.test.mjs` the plugin module import allowlist | `security-invariants`, `checks` |
| G3 | A plugin table that tells projects apart by `project_id` | `tests/security-invariants-partition-isolation.test.ts` (`UPP-05`): makes the tables every shipped plugin declares and reads their columns. Platform loops over partitions walk `listPartitions()`, never `listProjects()` or the `projects` directory, and no `project_rows` comes back; that half is judged in review | `security-invariants` |
| G4 | An overview or a publication that wakes or opens projects it does not concern | `tests/call-budget.test.ts` (S-partition-wake-scope): 20 projects, 19 asleep, the same number of databases opened, no project opened, no instance or process started | `product-subset` |
| G5 | A sync round that carries the access token or a path of this machine; a package under the platform's own identity | `tests/security-invariants-sync-outbound-scan.test.ts` (S-sync-outbound-no-secrets), `tests/security-invariants-person-settings.test.ts` (`UPP-15`) and the tests of [S-reserved-host-prefix](../../docs/system/security-invariants/S-reserved-host-prefix.md) | `security-invariants` |

## CI

`.github/workflows/ci.yml`; the required check is still `Verify`, which needs every job below that is not skipped by a
successful change selection (`scripts/ci-test-selection.mjs`).

| Job | What it runs |
| --- | --- |
| `build` | `pnpm build` once on Linux; every Linux job unpacks the same outputs |
| `checks` | Secret scan; shell and Python checks (`native-checks.mjs shell` / `python`, when such files changed); the guardrails (`node scripts/check-health-gates.mjs`); tiered spec-reference check (`node scripts/check-spec-coverage.mjs --strict-refs`, blocking `stale-reference` and `duplicate-id` while keeping `uncovered` report-only, Decision 107 `#57`); the blocking lint rules (`pnpm lint:ci`); package boundaries; the product launchers' `tsc` and test typecheck (`pnpm typecheck:tests`, Decision 107 `#52`); the product contract tests (step "Build product contracts hold": `storage-baseline`, `home-store-baselines`, `release-assets`, `installer-symlink-dependencies`, `shell-page-gate`, `artifact-type-gate`, `artifact-declaration-gate`, `secret-scan`, `style-has-scope`, `soft-workbench-refinement`, `fill-message`, `sdk-ui-markup`, `project-deletion-declarations`, `system-action-words`); `pnpm test:contracts`; the guardrail and CI scripts' own tests when their inputs changed (`node scripts/run-tests.mjs --gate-rules`). It replaced the old `gates`, `gates-built`, two `gate-rules` shards, `secret-scan` and `shell-checks` jobs |
| `native-checks` | rustfmt, clippy and `cargo test`, the Swift type check (macOS; only when native inputs changed) |
| `security-invariants` | `pnpm test:security` (with Linux Chrome hard preflight + `--no-sandbox` and `--fail-on-all-skipped`), 5 shards (was 8) |
| `security-invariants-macos` | `pnpm test:security:macos --with-macos-cases`, 2 shards (skipped on pull requests and `merge_group`; runs nightly on `main`, on unverified pushes and on manual runs) |
| `product-subset` | `tests/ci-product-subset.txt`, 3 shards (was 6); the runner itself refuses a broken list or quarantine file |
| `account-login` | the P1 login contract and regression against the pinned Auth revision |

No CI step runs a test that scans source text with a pattern or counts occurrences per file against a recorded number. The rules such
tests once held (the Host registers no artifact version for a plugin, platform code holds no plugin's internal objects, a new whole-page
producer needs a shell-page exception, interface words are not glued to Chinese punctuation) are norms in
[`docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md`](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md) §5, checked in review
(user 2026-12-09, sweep-11). The behaviour behind them stays tested where it can be observed: `artifact-declaration-gate` refuses an
undeclared artifact write, `shell-page-gate` crawls a seeded workbench, and `style-has-scope` and `soft-workbench-refinement` read the
stylesheets the host serves (user 2026-12-30); the same rules on the source text (`style-source-rules`) run only in the full suite.

The full suite (`.github/workflows/full-suite.yml`, the `full-suite` label, nightly and manual) runs every test file on 14
shards (ratified by Decision 87 A4-1; was 30/60). The full-screen visual crawl tests run there too and are informative only; the separate visual-audit workflow
is gone. The release workflow still runs `scripts/verify-release-versions.mjs --tag`.

## Data files in this folder

| Path | What it is | Who changes it |
| --- | --- | --- |
| `platform-plugin-names.json` | Every platform file that still names a plugin on main: its count and the item or lane that removes it (Health 3). Lines are lowered or deleted as the names go; a new line is never added | The lane that removes a name lowers or deletes its line in the same PR |
| `secret-allowlist.txt` | Known test values the secret scan lets through, each with a reason (read by `scripts/check-secrets.mjs`) | People, in review |
| `table-owners.json` | The table-owner allowances: `shared` (tables several packages write on purpose: owner, users, reason; empty today), `same_name` (a table two packages each create in different databases; empty today), `areas` (a directory inside a package that owns its tables as a package would: Feed's `src/store`). Checked in both directions, so an entry that no longer matches the code fails | People, in review |
| `page-asset-budgets.json` | Reference sizes for routes, total payloads and the four first-screen routes' cold and warm ceilings, read by the on-demand tools `pnpm page-assets:check` and `node scripts/gates/first-screen.mjs`. Not a CI gate; raising a ceiling or moving an asset off a route is explained in the PR | People, in review |
| `first-screen.json` | The fixed project and requests the first-screen sampler measures (`scripts/first-screen/manifest.mjs`) | With the change that needs it |
| `lint/*.grit` | The repository's own Biome rules (`no-empty-catch.grit`, `no-double-cast.grit` remind; `no-window-dialog.grit`, `no-compat-name.grit`, `no-hardcoded-locale-format.grit`, `no-handwritten-action-input.grit`, `no-hand-joined-ui-list.grit` also block through `lint/ci/biome.jsonc`), see "Static checks" | People, in review |

## On-demand tools

None of these block CI. Run them when the change calls for it and say what they showed in the PR.

| Tool | What it shows |
| --- | --- |
| `pnpm page-assets:check` (`scripts/gates/page-assets.mjs`) | Static asset sizes per route against `page-asset-budgets.json` (see `docs/cli-and-development.md`, "Page asset sizes") |
| `node scripts/gates/first-screen.mjs` | First-screen bytes sampled over HTTP from an isolated Home (see `docs/cli-and-development.md`, "First-screen bytes") |
| `pnpm visual:compare` | Pixel comparison of shared styles and the shell |
| `node scripts/check-spec-coverage.mjs` | Whether the acceptance criteria of specs in progress have IDs and tests that cite them (`--strict-refs` is the tiered blocking gate for `stale-reference` and `duplicate-id` wired into CI `checks` and `pnpm t1` per Decision 107 `#57`; `--strict` additionally fails on `uncovered` and stays on-demand; `specs/README.md`, "Acceptance IDs") |
| `node scripts/gates/translations.mjs --missing` | Print every repository failure, including dynamic calls and unreferenced words |
| `node scripts/test-imports.mjs --check --chains` / `--report` / `--write` | Which test processes load a package twice, and the rewrite plan that fixes them |
| `node scripts/gates/package-inventory.mjs --table` / `--check` | Prints (`--table`) or verifies (`--check`) the machine columns of the package inventory in `docs/system/PACKAGE-BOUNDARIES.md` §7 |
| `pnpm typecheck:tests` | TypeScript diagnostics of `tests/` (passes cleanly; now runs in `pnpm t1` and CI `checks` per Decision 107 `#52`, and can also be run standalone) |
| `pnpm lint` | Biome over the code folders, see below |
| `node scripts/audit-ui-copy.mjs --strict` | The interface copy and language hygiene audit (`apps/workbench/README.md`, "UI text") |

<a id="test-import-splits-guardrail-5"></a>
## Test import splits (Health 4, guardrail 6)

One test process that loads a package twice, once from source (`../P/src/…`, run by tsx) and once from its build (the package
name, `../P/dist/…`, or the package name inside another package's build), holds two module instances: `instanceof` fails
across them, module caches and `AsyncLocalStorage` state are duplicated, and a test can change one copy while the code under
test uses the other.

- **What is a process:** each `tests/*.test.{ts,mts,mjs}` file (the runner starts one process per file) with the `tests/`
  helpers it reads; a `tests/` file no test imports (a fixture started with `fork` or `spawn`) is a process of its own.
- **How the graph is walked:** static `import`, `export … from`, `import()` and `require()`; type-only imports load nothing.
  Inside a package's `src/` is source; a package name or `dist/` path is build, read back as `src/` by the uniform `tsc`
  layout. The walk is `scripts/test-imports/graph.mjs`, shared by the guardrail and the rewrite tool.
- **Fix:** `node scripts/test-imports.mjs --report [<file>…]` prints the plan (public names through the package entry,
  everything else from `src/x.ts` to `dist/x.js`); `--write` applies it together with every file that must change with it.
- **Not seen:** `import()` inside package code, computed specifiers, `createRequire`, package-internal tests the runner does
  not run, and which file a test starts as a child process.

Tests: `node scripts/run-tests.mjs tests/health-gates-test-imports-tool.test.ts`.

<a id="interface-words-part-of-guardrail-6"></a>
## Interface words (Health 8, guardrail 10)

[The shared checker](../translation-check/README.md) reads a snapshot of relative paths and file contents. It follows
SDK UI imports (`t`, `t.text`, named `tryUiText`), constant aliases and locally forwarded parameters in the syntax tree.
A fixed property or literal subscript selects that entry. A computed index collects the possible words at that level.
The SDK compares keys and named arguments across declared languages.

- **Repository.** `scripts/gates/translations.mjs` loads the checker from source before a build. It checks the registered
  platform packs (including the workbench's nested `catalog/` pack and continuity copy unified under `workbench.local-collab.continuity.*`), built-in plugins, framed surfaces, official
  integrations and shipped content packs. It resolves public words against the platform packs, requires English and
  checks the declared languages. Undeclared or missing locale files anywhere under `apps/`, `packages/`, `modules/`,
  `horizontal/`, `plugins/`, `server/` or `tooling/` (outside tests/fixtures), incorrect owner or language markers, duplicate keys,
  HTML-like markup (except in content packs), retired translators, duplicate folder owners, missing prefixes, and direct
  call sites (`t`, `t.text`, `globalThis.t.text`, `tryUiText`, `say`, `say.text`, `globalThis.say.text`, typed `TextArgs` translator ports) that omit
  required `{arg}` placeholders fail the gate (`ui.locale_missing_args`).
  `health:check` and the standalone command both use `repositoryProblems` (decision 97 ⑤). They also fail on
  dynamic keys and unreferenced words, and on a sentence that calls the person's own Assistant by the generic word instead of
  `{assistant}` (decision 157): sentences about any other assistant are listed with why in `assistant-generic-words.json`. Use `--calls` for resolved reads, `--dead` for unreferenced keys and `--json` for totals.
  - In product `.ts`, `.mts`, `.tsx`, `.js`, `.mjs` and `.cjs` files the checker also recognises `globalThis.t`, the `readText` convention and typed
    translation ports (accepting `Record<string, string | number>`, `TextValues`, or `TextArgs`). It follows forwarded parameters through same-owner relative named imports, including aliases
    and chains of exported functions. Embedded browser scripts (matching `t`, `say`, `tryUiText`, `uiText`, `readText`, or shared wrappers) share wrappers by name across linked files.
  - It checks `text_key` and TextRef-shaped object initialisers (`key`, optionally `owner`, `args`, `fallback`) for
    dynamic expressions. It skips ambiguous lone keys in partial updates, request data, and plain single-argument calls
    such as `lookup({ key })`: a lone `{ key }` call argument only counts when passed to a word reader (`say`, an
    imported SDK `say` alias, or `*.text`), or as an explicit `key:` field in a third error-words argument (`{ key, args? }`).
    It also recognises explicit `*TextRef` / `ActionErrorText` type annotations, literals, literal alternatives, table
    lookups, declared skill words and forwarded text references. Reading `.text_key` or a known text reference's `.key`
    passes the reference on. An arbitrary `.key` has no such meaning.
  - Any matching stable string literal in scanned source or an inspected script counts as a reference, as do Manifest
    and content declarations and the display fields of declared skills and roles. This does not prove a word is shown.
- **Plugin CLI.** `dev` checks before starting the Host and `pack` before writing a code or content package. Only the plugin's
  `ui.locales.available` languages are required. The plugin need not supply the platform's `common.*` dictionary.
  A missing translation in a declared language, an argument mismatch or a missing local key written directly in an SDK
  call stops the command. A possible missing key inferred from a table or forwarded argument goes to `locale_notes`,
  alongside invalid or foreign source keys, omitted call-site placeholder arguments (`ui.locale_missing_args`), dynamic calls and unreferenced words. The CLI follows SDK bindings (`t`,
  `tryUiText`, `say`) in each source file, including CommonJS `require` of the SDK UI module, without applying repository
  naming conventions; unlike repository mode, heuristic `{ key }` data literals are ignored so ordinary records do not
  block packaging — only explicit `text_key`, explicit `*TextRef` / `ActionErrorText` annotations, `say` / `*.text`
  first-argument refs, and 3rd-argument `{ key, args? }` error-word objects qualify.
- The unreferenced-key check leaves `workbench.native-*` to `apps/desktop/src-tauri/build.rs` and the macOS
  `cargo clippy -D warnings` run (`node scripts/gates/native-checks.mjs rust`). See the
  [desktop coverage limits](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-ui-text-ownership-decision-97).

See [Workbench interface words](../../apps/workbench/README.md#integration-and-boundaries).
Tests cover both policies in `tests/translation-check.test.ts` and `tests/ui-text-locale-files.test.ts`.

The copy audit `node scripts/audit-ui-copy.mjs --strict` is separate and on demand: it checks the Chinese wording rules,
CJK leaking into `en.json`, Japanese quality rules, unwrapped/flat locale JSON files (`locale.unwrapped-pack`), and binary
`zh`/`en` branches or hard-coded locales/bare `.toLocaleString()` across production source (including `apps/local-host/src`
and `server/src`), while exempting intentional `workbench.catalog.assistant-mixed.*` mixed-script typography specimens unless
`--include-catalog` is passed.
It is a reminder, not a gate: no CI step or test runs it over the repository's copy (user decision, batch 113.3). Run it when you
change interface words, and before review; `--owner plugins/` (or any path prefix) narrows it to one owner, `--category` to one
rule family, and without `--strict` it only prints. What it reports is judged by the author and the reviewer. Its term rules follow
`docs/system/GLOSSARY.md`; the plugin names a button may capitalize come from each Manifest's `name_text` as the English pack words
it, so a new or renamed plugin needs no edit to the audit.

## Static checks (Biome)

Biome (the root `biome.jsonc`, one exact devDependency) is a reminder in the editor and in `pnpm lint`
(`biome lint --max-diagnostics=none`). The root rule set is not a CI gate and has no per-file baseline since `113-2`.

Decision 89 (2026-12-08) adds a second, blocking set: `pnpm lint:ci` runs only the rules listed in
`lint/ci/biome.jsonc`, over shipping code (tests and fixtures are left out, because a test may build an old shape to prove it is
refused), in CI step "Lint rules that block" and in `pnpm t1`. Each rule there is absolute: no baseline, no count, no per-file
exception. A rule joins it only with the existing hits already fixed, and only when it reads the syntax tree rather than counting
text. A Biome version cannot select one plugin with `--only`, which is why the set has its own configuration.

| Blocking rule | What it flags |
| --- | --- |
| `no-window-dialog` (`lint/no-window-dialog.grit`) | `window` / `globalThis` / `self` `.confirm` / `.alert` / `.prompt` calls; use `pageConfirm()` in workbench pages, `host.confirm` / `host.prompt` in plugin pages |
| `no-compat-name` (`lint/no-compat-name.grit`) | A declared name (binding, property, private member) starting `legacy`, `compat` or `backfill` in either case; pre-1.0 changes a contract or store in place and keeps no compatibility path (`AGENTS.md`) |
| `no-hardcoded-locale-format` (`lint/no-hardcoded-locale-format.grit`) | An `Intl.*Format` / `Intl.Collator` given a hardcoded `zh` / `ja` / `ko` / `en-US` locale literal, or `.toLocale*String()` given a hardcoded BCP-47 literal; format with the active locale or the SDK locale helpers instead |
| `no-handwritten-action-input` (`lint/no-handwritten-action-input.grit`) | An action handler (`handle` property/method, `bindActionHandler`, `bindOwnerPluginAction`, `defineAction`) that asserts its input parameter (`as X` or `<X>`) or annotates its input parameter with anything but `InferActionInput<…>` or `unknown` (for `handle`, 2-parameter `(caller, input)` forms), an input type written by hand at `createActionDefinition`, and a definition asserted, annotated or checked (`satisfies`) as `ActionDefinition<X, …>`. `InferActionInput<…>` joined with a hand-written type counts as hand-written. Read the type from the schema with `InferActionInput`. Public contracts (`packages/contracts`) and tests are out of scope. |
| `no-hand-joined-ui-list` (`lint/no-hand-joined-ui-list.grit`) | A list joined with a word read from the dictionary — either directly (`.join(reader("…"))`) or via a same-scope `const sep = reader("…"); list.join(sep)` binding — where `reader` is `t`, `uiText`, `say`, `readText`, `readLocaleText`, `readWorkbenchText`, or `text` (optionally prefixed with `globalThis.` or suffixed with `.text`); a list a person reads goes through `listArg` / `format.list` (decision 97). Joins with a literal (data, model text) are not matched. |

The reminder rule set of the root `biome.jsonc` (it also lists the five blocking rules, so the editor shows them):

| Rule | What it flags |
| --- | --- |
| plugin `no-empty-catch` (`lint/no-empty-catch.grit`) | A `catch` clause with neither a statement nor a comment. Write why the error is dropped, or handle it |
| plugin `no-double-cast` (`lint/no-double-cast.grit`) | `x as unknown as T` and its bracket and angle-bracket variants |
| `nursery/noFloatingPromises` | A promise neither awaited, returned, handled nor marked `void`. Cross-package calls imported by package name require built `.d.ts` / `node_modules` type resolution (in-place `pnpm lint` after `pnpm build`; closing this cross-package blind spot is tracked in the post-113 backlog) |
| `suspicious/noExplicitAny` | A written `any`; use `unknown` and narrow |
| `suspicious/noConsole` | Leftover `console.*`; switched off for `scripts/**`, `apps/local-host/src/cli-protocol.ts`, `apps/desktop/launchers/**`, `tooling/plugin-cli/**` |
| `suspicious/noDebugger` | `debugger` statements |

`files.includes` covers the TypeScript and ES modules under `apps`, `horizontal`, `modules`, `packages`, `plugins`, `server`,
`tooling`, `tests`, `scripts` and `examples`. `"!!.claude"` keeps Biome out of other sessions' worktrees (each carries its own
root `biome.jsonc`); it is anchored on purpose, because `!!**/.claude` would also match the `.claude` in the path of a
worktree checkout and lint nothing there. `"!!tooling/gates/lint/ci"` keeps it out of the blocking set's own root
configuration. A rule is switched off for a directory only in `overrides`, with the reason beside it.

## Rust, Swift, shell and Python

`scripts/gates/native-checks.mjs` (its header is the source of the rules). No numbers and no baseline: pass, or fail with
every warning an error. Locally: `node scripts/gates/native-checks.mjs rust|swift|shell|python`.

| Check | Command | Scope |
| --- | --- | --- |
| Rust format | `rustfmt --check` | Every tracked `.rs`, only in the crates registered in `RUST_CRATES` (`apps/desktop`, `apps/sync-worker`, `server/src`) |
| Rust lint and tests | `cargo clippy --all-targets --locked -- -D warnings`, `cargo test` | The desktop crate on macOS; the sync worker and the server module against `wasm32-unknown-unknown`. CI pins `RUSTUP_TOOLCHAIN`; moving the pin is its own change that cleans the new warnings |
| Swift | `swiftc -typecheck` | The material extractor and the computer helper; every tracked `.swift` must be registered in `SWIFT_UNITS` |
| shell | `shellcheck --severity=warning` | Every tracked `.sh` and extensionless sh/bash script |
| Python | `python3 -I`, `ast.parse` | Every tracked `.py` must parse |

A missing tool exits 2, not 0. Each rule is broken once in `tests/native-checks.test.mjs`. In CI, Rust and Swift run in the
macOS `native-checks` job and shell and Python in the `checks` job, both only when a selection that succeeded says such inputs
changed (`NATIVE_RUN_WHEN` in `scripts/ci-test-selection.mjs`; a failed or unknown selection runs them). A Workbench language file
counts only when its `workbench.native-*` words differ from the base: the desktop build compiles those, not the page's words.

## Rules that are no longer machine-checked

`113-2` retired these gates. Where they enforced a rule people should still follow, the rule stays as written guidance for
authors and reviewers:

- Register every page-level DOM `CustomEvent` in `packages/contracts/src/platform/dom-events.ts`, in the same change as the code
  that dispatches it ([UI Platform](../../docs/platform/UI-PLATFORM.md#events-and-state-ownership-in-the-page)).
- No compatibility markers or historical-format readers (`legacy`, `compat`, `backfill`): the pre-release stage keeps no
  migrations (`AGENTS.md`). Declared names starting with these words are blocked again by the `no-compat-name` lint rule
  (see "Static checks"); comments, `@deprecated` and `ALTER TABLE` stay with review.
- A change to a public API (contracts subpaths, the plugin SDK, a package's `./contract`) says in the PR what it means for
  callers; there are no API snapshots to refresh.
- Contextual ranking (`apps/local-host/src/contextual/ranking.ts`, moved out of `packages/kernel` in `119-2`) stays pure: no I/O, no module-level mutable state, and no plugin or action IDs in code (`docs/system/PACKAGE-BOUNDARIES.md` §6).
- What an action takes is written once, in its schema; handlers and stores read their types from it
  (`docs/system/DEVELOPMENT-REQUIREMENTS.md`). The `no-handwritten-action-input` lint rule reports the handler and the definition; an
  input type a store writes for itself stays with review.
- Review screenshots go to the ignored `.impeccable/qa/review/`; the root `.impeccable/` holds no committed images, and new images are not committed by default
  (`docs/system/REPOSITORY-HYGIENE.md`).
- `docs/` holds no raw data captures and no developer-machine paths (`docs/system/REPOSITORY-HYGIENE.md`).
- A new root entry is a reviewed decision: the pull request says why it cannot live elsewhere (`docs/system/REPOSITORY-HYGIENE.md`).

Retired outright, with nothing to follow: per-file counts and the local baseline, merge drivers and `pnpm merge:regenerate`,
public API snapshots and `pnpm api:update`, the test typecheck baseline and `pnpm typecheck:tests:check`, `limits.json`,
host line reports, the doc link and document shape checks, the package inventory table check, the Biome lint policy gate,
strict `uncovered` spec-coverage blocking (`--strict`; tiered `--strict-refs` for `stale-reference` and `duplicate-id` remains active in PR CI `checks` and `pnpm t1` per Decision 107 `#57`) and the release-version step in PR CI, and the visual-audit workflow.

## Pane and document checks

After a build, run the existing tests with `node scripts/run-tests.mjs` and the relevant paths below. These checks use the current test jobs and page budgets.

- `tests/plugin-css-tokens.test.mjs` in `boundary:test:built` parses shipped CSS for private selectors and catalog styles in shared sheets. Pane layouts respond to their containers. Viewport overlays and input, height and motion queries remain available.
- `tests/plugin-css-tokens.test.mjs` checks custom properties in plugin sources, platform frames and shared sheets. `tests/plugin-declarative-mounting.test.ts` checks that the catalog has no production route.
- `tests/plugin-declarative-mounting.test.ts` checks object location through a declared record row, search row or direct record view. `tests/ui-request-client.test.ts` checks appearance and interaction programs in standalone documents. Both run in `test:contracts`. `tests/security-invariants-appearance.test.ts` also opens an installed page with a non-default skin.
- `tests/workbench-frame.e2e.test.ts` and `tests/pages-actions.e2e.test.ts` exercise split panes, side panels and recovery. Use the [design guide](../../docs/design/DESIGN.md#verification) to check visual quality, keyboard and touch in real callers.
