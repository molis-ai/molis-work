# Guardrail modules (scripts/gates)

Status: current. This folder holds the implementation of the repository guardrails and of a few on-demand tools. What each
guardrail guards, how to run it, the CI layout and the data files are in [tooling/gates/README.md](../../tooling/gates/README.md);
this file says which module does what, what each refuses and how to change one. Since `113-2` (decision 70) every module here
runs on the working tree alone: no merge-base comparison and no per-file count baseline (the only shrinking manifest is
`tooling/gates/platform-plugin-names.json` for Health 3 / guardrail 5, checked against exact current counts in the working tree;
`tooling/gates/table-owners.json` is checked in both directions).

## Entry points

| Entry | Runs |
| --- | --- |
| `scripts/check-health-gates.mjs` (`pnpm health:check`) | `security-invariants.mjs`, `table-owners.mjs`, `platform-plugin-names.mjs`, `test-import-splits.mjs`, `test-assert-matchers.mjs`, `home-runtime-entries.mjs`, `vendored-provenance.mjs`, `translations.mjs` |
| `scripts/check-package-boundaries.mjs` (`pnpm boundary:check`) | The test kit's import and cycle rules (`packages/test-kit/src/boundaries.ts`), `project-sqlite-driver.mjs`, `platform-plugin-imports.mjs`, `plugin-builtin-imports.mjs`, `plugin-package-integrity.mjs`, `action-contract-cycle.mjs`, `source-import-cycle.mjs`, and the workspace package list (`scripts/workspace-packages.mjs`) |
| `scripts/check-secrets.mjs` (`pnpm secrets:check`) | The secret scan, with `tooling/gates/secret-allowlist.txt` |
| `native-checks.mjs` | Rust, Swift, shell and Python checks |

Every check module exports a function of a snapshot `{ files, read(file) }` (the tracked files of the working tree and a
reader; a tracked file deleted from the tree reads as `null`) or of a repository root, and returns a list of problems. A
module never imports another rule module; shared reading lives in `markdown.mjs`, `giant-units.mjs`
(`isSource`) and `home-runtime-entries.mjs`.

## Security invariants (`security-invariants.mjs`)

Reads every record under `docs/system/security-invariants/` and fails when:

- an ID is not unique or does not match its file name;
- a record names no test, a named test file does not exist, or a reference has no non-blank title fragment
  (`tests/x.test.ts「first」「second」`), or a fragment does not occur in its file;
- a test in the CI column is not run by CI: it must be named (or matched by a glob) in the root `package.json` scripts
  `test:security` or `test:contracts`, in `.github/workflows/ci.yml`, or be an entry of `tests/ci-product-subset.txt` that is
  not in `tests/quarantine.json` (a subset list with a problem of its own counts for nothing); a darwin-only fragment in the
  CI column must be covered by a PR-blocking `macos-*` job in `.github/workflows/ci.yml` (parsed via job `if:` conditions), or
  explicitly marked nightly macOS-only (`仅夜间 macOS` / `nightly macOS`) when covered only by a non-PR macOS job (`test:security:macos` / `--with-macos-cases`);
- a Rust test of the desktop crate (`apps/desktop/…/file.rs「fn_name」`) names no `#[test]` fn of that name in the file, or sits
  in the CI column while no blocking `ci.yml` job runs `node scripts/gates/native-checks.mjs rust` (which runs `cargo test`);
- a `tests/security-invariants-*.test.ts` or `*.e2e.test.ts` file is named by no record;
- a `.ts` path in the code column is not a tracked file written from the repository root.

Not read: whether a named test asserts its row. That is review. Tests: `tests/security-invariants-doc.test.ts`,
`tests/health-gates-ci-conflict-records.test.ts`.

## Table owners (`table-owners.mjs`)

A table is read and written only by the package that creates it.

| Item | Rule |
| --- | --- |
| Owner | The nearest directory above a source file with a `package.json`, or an `areas` directory of `tooling/gates/table-owners.json`, whichever is nearer. A table's owner is the package whose SQL text has `CREATE [VIRTUAL] TABLE <name>` |
| Refused | Another package's SQL that does `SELECT … FROM`, `JOIN`, `INSERT INTO`, `REPLACE INTO`, `UPDATE`, `DELETE FROM`, `ALTER TABLE` or `DROP TABLE` on it. Quoted names and `main.` / `temp.` prefixes are read |
| Read | Strings and template strings (from the syntax tree, not comments) in TypeScript source under `apps`, `horizontal`, `modules`, `packages`, `plugins`, `server`, `tooling`; not tests, fixtures, `dist` or `.d.ts`. SQL keywords are upper case only |
| Message | `<file>:<line> reads|writes table "<table>", which <owner> creates; go through that package's own API` |
| Fix | Let the owner export a read function or a command and call it. Do not add an allowance to make it pass |
| Allowances | `shared`, `same_name` and `areas` in `tooling/gates/table-owners.json`, each checked against the code in both directions (a listed package that no longer uses the table, an area that no longer creates one, a reason under 20 characters all fail) |
| Not seen | Table names that are not literals (`FROM ${table}`), the second table of a comma join, attached databases, SQL built by concatenation or outside TypeScript, `PRAGMA table_info(…)` |

Tests: `tests/health-gates-table-owners.test.ts`.

## Test import splits (`test-import-splits.mjs`)

Absolute zero: no test process loads a package from both source and build. The graph walk is `scripts/test-imports/graph.mjs`,
shared with the rewrite tool `scripts/test-imports.mjs`; rules, limits and the fix are in
[tooling/gates/README.md](../../tooling/gates/README.md#test-import-splits-health-4-guardrail-6). Tests:
`tests/health-gates-test-imports-tool.test.ts`.

## Refusal assertions (`test-assert-matchers.mjs`)

F-TEST-03: a refusal test must check what was refused. Three shapes accept any error, so a test of a `C-01..C-12` refusal written
that way passes for the wrong reason (a `TypeError` from a typo, a missing fixture):

1. One argument, `assert.throws(fn)` / `assert.rejects(p)`: nothing says which error is expected.
2. A string second argument, `assert.throws(fn, "…")` / `assert.rejects(p, "…")`: Node treats it as a failure message only when
   nothing is thrown. A template, a string concatenation, `JSON.stringify(…)` or `undefined` counts as a string.
3. A tautological second argument (`() => true`, `(_) => { return true; }`, `Boolean`, `Object`, `{}`, `/.*/` / catch-all regex):
   every error passes without inspecting code, type, or message.

Every tracked test file across the workspace (`tests/**`, package `test(s)/**`, and `*.test.{ts,mts,mjs}`, excluding `specs/archive/`)
is read from the syntax tree; the receiver is `assert` / `strict` / `nodeAssert`, `t.assert`, or any
name the file imports from `node:assert` (`import m_x_assert from "node:assert/strict"`, `import { rejects } from "node:assert"`).
Pass the expected error as argument 2: prefer `{ code: "…" }` (codes are the public contract, message text is not), else an
`Error` class, `{ name: "…" }`, a non-trivial `RegExp` or a validation function that actually checks the error; a message for the
no-throw case goes in argument 3. Tests: `tests/health-gates-test-assert-matchers.test.ts`.

## Vendored packages (`vendored-provenance.mjs`)

1. Every `vendor/**/*.tgz` has `<file>.sha256` and `<file>.provenance.json` beside it.
2. The `.sha256` and the provenance's `artifact` (file, bytes, sha256, integrity) match the archive; `source.commit` is a full
   commit and `source.dirty` is false.
3. A `.sha256` or `.provenance.json` without its archive is left behind and fails.
4. A patch named in `alsoBuildableFrom.patch` is in the folder with the recorded size and SHA-256.
5. `vendor/prologue-sdk/patch-history.json` is well formed and none of the recorded patches is back in the folder.

The numbers in `patch-history.json` and the existence of a recorded commit are checked for shape only; to check them again,
use the commands in [vendor/prologue-sdk/README.md](../../vendor/prologue-sdk/README.md). Tests: `tests/vendor-provenance.test.ts`.

## Plugin packages

`pluginPackageProblems` in `home-runtime-entries.mjs` checks the package declarations and factory ownership used by the standard package build.
It rejects a second registry in the apps and any production dependency on a plugin source package.
The tests exercise malformed inputs, stale lists, the contents of the built packages and the live installation records in
`tests/plugin-registry-generation.test.ts`.

## Interface words (`translations.mjs`)

Missing keys and argument mismatches for every declared language, and the structure of word packs; see
[tooling/gates/README.md](../../tooling/gates/README.md#interface-words-health-8-guardrail-10). On its own:
`node scripts/gates/translations.mjs --missing`. Tests: `tests/translation-check.test.ts`.

## Package boundary modules

All of these are steps of `pnpm boundary:check`, with no baseline and no exception list unless the module says so.

| Module | Refuses | Tests |
| --- | --- | --- |
| `project-sqlite-driver.mjs` | Any code that opens `better-sqlite3`, including text handed to `node -e`, `eval`, `new Function`, `vm` or an eval worker. Two SQLite libraries on one file in one process drop each other's locks (S-46) | `tests/project-sqlite-driver-boundary.test.mjs` |
| `platform-plugin-imports.mjs` | Platform code that imports a plugin package (PEQ-03, `specs/archive/plugin-equal-standing/spec.md` §3); the remaining Host wiring is locked to its existing entry files | `tests/builtin-plugin-assembly-gate.test.ts` |
| `plugin-builtin-imports.mjs` | `child_process` in `plugins/native/{git,coding,diff}`; `fs`, `fs/promises` and `module` in `plugins/native/git` (with or without `node:`), via `import`, `export … from`, `import()`, `require`, `process.getBuiltinModule`, or a computed specifier. Processes go through the platform's restricted execution service, files through private storage, `scratch()` and reviewed writes (109-2) | `tests/plugin-builtin-imports-boundary.test.mjs` |
| `plugin-package-integrity.mjs` | A plugin under `plugins/` or `examples/` that ships a `manifest.json` that does not parse, has no UUID `plugin_uuid`, no `entrypoints`, is missing from `package.json` `files`, or disagrees with the `plugin_uuid` literal in `src/index.ts` | `tests/package-boundary-must-contain.test.mjs` |
| `action-contract-cycle.mjs` | The public action contract inside a static runtime import cycle (AC-07) | `tests/package-boundary-must-contain.test.mjs` |
| `source-import-cycle.mjs` | A circle of files that load each other, in `apps/local-host/src`, in a package split out of it (`62-4B-2`), in `horizontal/sessions/src`, or in `horizontal/agent-host/src` | `tests/source-import-cycle.test.mjs` |

## On-demand tools in this folder

| Module | Use |
| --- | --- |
| `page-assets.mjs` (with `page-assets-measure.mjs`, `page-assets-baseline.mjs`, `page-assets-policy.mjs`) | `pnpm page-assets:check`: route and total payload sizes against `tooling/gates/page-asset-budgets.json` |
| `first-screen.mjs` | First-screen bytes sampled over HTTP (`docs/cli-and-development.md`, "First-screen bytes") |
| `spec-coverage.mjs` | Read by `node scripts/check-spec-coverage.mjs`; see below |
| `package-inventory.mjs` | `--table` prints the machine columns of the package inventory in `docs/system/PACKAGE-BOUNDARIES.md` §7; `--check` verifies the committed table against the code |

### Spec acceptance IDs (`spec-coverage.mjs`, tiered CI gate)

`node scripts/check-spec-coverage.mjs` reports whether the acceptance criteria of specs in progress have IDs and whether tests
cite them. Without flags it exits 0 whatever it finds; `--strict-refs` exits 1 on `stale-reference` and `duplicate-id` while keeping
`uncovered` report-only, and runs in CI `checks` and `pnpm t1` (Decision 107 `#57`); `--strict` additionally fails on `uncovered`
and stays on-demand; a wrong argument or an unreadable repository exits 2. The writing rules are in [specs/README.md](../../specs/README.md), "Acceptance IDs".

| Problem | Meaning |
| --- | --- |
| `unnumbered` | A section whose title contains 验收 has no ID and no `验收编号：不适用（理由）` |
| `criterion-without-id` | Under a heading that already has numbered items, another item or row has none |
| `uncovered` | No test file cites the ID, and it is not marked `[人工]` or struck through |
| `stale-reference` | A test cites an ID that no spec defines, or one that was withdrawn |
| `duplicate-id`, `prefix-shared`, `prefix-mixed`, `reserved-prefix` | An ID defined twice; a prefix used by two specs; one spec using two prefixes; `BL` or `PMR` used |
| `exempt-without-reason`, `exempt-but-numbered` | `验收编号：不适用` without a reason; an exemption that still defines IDs |

Archived specs (`specs/archive/<dir>/spec.md`) count as definitions only. Tests: `tests/health-gates-spec-coverage.test.ts`.

<a id="platform-plugin-namesmjs-guardrail-7"></a>
## platform-plugin-names.mjs (Health 3, guardrail 5)

`platformPluginNameProblems(snapshot, isSource)` counts, per platform source, the places that name a plugin (the ids come from
the plugin directories and their Manifests' `plugin_uuid`, never written here; the two generated registries are not counted;
per User 2026-12-06 approval #18, TS comments are stripped via the TS AST and generic HTML/VCS/PDF/UI/English bare words
`form`/`git`/`diff`/`issues`/`pages`/`schedule`/`todo`/`inbox`/`risk`/`workflows`/`images`/`ppt` are not counted as bare strings,
CSS/data selectors, or filenames, while plugin UUIDs, packages, `io.molis.work.*`, `<id>[.:_]<x>` compounds, legacy tokens, and
distinct plugin names remain strictly blocked for all plugins). It also counts the words of each platform dictionary
(`apps/workbench/resources/locales/<locale>.json`, `horizontal/plugin-studio/locales/<locale>.json`, and
`modules/shelf/locales/<locale>.json`; dev component-board samples under `apps/workbench/resources/locales/catalog/` are
excluded) that name a plugin or official-integration provider by its display name in that language, read from the plugin's
own `<prefix>.directory.name` (including `plugins/official-integrations/catalog/providers/<id>/locales/<locale>.json`;
user 2026-12-14, decision 97; the generic short ids above are left out here too). It compares each file with its line in
`tooling/gates/platform-plugin-names.json`: an unlisted file or a higher count fails, and a line its file no longer matches must
be lowered or deleted. Tests: `tests/health-gates-platform-plugin-names.test.ts`.

## Adding or changing a guardrail

A new blocking check must hold a `C-01..C-12` floor or prevent real, irreversible damage, and must be absolute: it fails on a
problem in the working tree and has no baseline, no number that may only fall and no merge-base comparison. Changing a
guardrail or CI is a red line: ask the user first. Quality rules go to the development requirements, the Skills and the
reviewers' prompts instead.

1. Write `scripts/gates/<name>.mjs` exporting `(snapshot) => string[]`; each problem names the file, the line and the fix.
2. Add one line to the `guardrails` list of `scripts/check-health-gates.mjs`, or to the error list of
   `scripts/check-package-boundaries.mjs` when it needs the built test kit.
3. Add a test that breaks the rule once in a scratch repository and checks it fails, and checks the lawful forms do not. Name it
   `tests/health-gates-<name>.test.ts` so the `checks` job's "Guardrail and CI script tests" step picks it up, or add it to the
   required list in `scripts/run-tests/strata.mjs`.
4. Start every script's main block with `if (isMainScript(import.meta.url))` (`scripts/script-paths.mjs`); comparing path
   strings exits 0 without running from a symlinked or encoded path.
5. Update [tooling/gates/README.md](../../tooling/gates/README.md) and this file in the same change.
