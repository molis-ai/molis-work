# Agent text audit — P1 ledger summary

> 归档（2026-12-31）：判定为**已实现**。P1 台账、P2 门禁与 CI 落盘（决定 89）、消融及 P3 文档瘦身均已于 2026-12-09 完成；原始 `ledger.jsonl` 与 `inventory.jsonl` 已移至 Git 历史 `a45ddf09fc`。

Date 2026-12-08, from `origin/main` 377e2b9a1a. Plan and user decisions: Claude Docs doc 「开发文档精简与可执行化方案」 §9.
The P1 ledger itself is documentation only. P2 added gate and CI changes, recorded in [§ P2 outcome](#p2-outcome-2026-12-08) and decision 89. The current state and next steps are in [HANDOFF.md](HANDOFF.md).

## Files

| File | Contents |
| --- | --- |
| `ledger.jsonl` *(removed to Git history `a45ddf09fc`)* | One row per claim: path, line range, heading, bytes, `kind`, `class` (restates / enforceable / judgment), `enforced_by`, `proposal`, `evidence`, `claim`, `confidence`. Retrieve via `git show a45ddf09fc:specs/agent-text-audit/ledger.jsonl` |
| `HANDOFF.md` | Where the audit stands, the user decisions of 2026-12-08, the eval setup, the pilot and next steps |
| `inventory.jsonl` *(removed to Git history `a45ddf09fc`)* | Every markdown file with tier and scope. Only `scope: agent-doc` (151 files) is classified. Retrieve via `git show a45ddf09fc:specs/agent-text-audit/inventory.jsonl` |

Out of scope:
- product-shipped skills and prompts (`scope: product`, 259 files);
- the per-invariant pages under `docs/system/security-invariants/` (`registry`);
- specs and docs history (`record`, 2011 files);
- `vendor/`.

## Totals (3,441 rows, about 2.66 MB)

| Class | Rows | Bytes | Share |
| --- | ---: | ---: | ---: |
| restates: code, tests or another doc already say it | 2,491 | 2,130,826 | 80% |
| judgment: needs a human or model to apply | 705 | 409,426 | 15% |
| enforceable: a type, schema, AST rule or test could hold it | 245 | 115,405 | 4% |

| Proposal | Rows | Bytes |
| --- | ---: | ---: |
| delete | 1,770 | 1,521,232 |
| condense | 822 | 651,101 |
| keep | 451 | 165,617 |
| generate (derive from code or the Manifest) | 160 | 213,302 |
| grit-lint / boundary-check / health-check / type / manifest-schema / test / settings-hook | 238 | 104,405 |

Text agents load directly (AGENTS.md, CLAUDE.md, `.cursor/rules`, `skills/`) is about 402 KB: 69% restates, 23% judgment, 8% enforceable. For docs/system, package READMEs and root docs it is about 2.25 MB: 82% restates, 14% judgment, 4% enforceable.

## Largest delete or generate blocks

| File | Bytes | Delete/generate | Why |
| --- | ---: | ---: | --- |
| `docs/system/CALL-CHAINS.md` | 233 K | 224 K | Restates call paths in code; old issue references |
| `docs/system/HUGE-CLASS-MIGRATION.md` | 105 K | 105 K | Archive; the gate it describes was removed in 113-2 |
| `DESIGN.md` | 185 K | 88 K | Token tables duplicate `packages/design-system/resources/ui-spec.json` |
| `docs/system/RUNTIME-MIGRATION.md` | 72 K | 72 K | Finished migration |
| `docs/system/EXTENSION-POINTS.md` | 71 K | 70 K | Historical cost counts; retired Text Stats plugin |
| `docs/system/HOME-DATA.md` | 91 K | 57 K | Tables derivable from `homeStores()` / `HOME_DATABASE_TABLES` + `table-owners.json` |
| `packages/storage`, `apps/workbench`, `packages/plugin-runtime` READMEs | 155 K | 141 K | Repeated blocks: hand-kept "改动后必跑" test lists, entry/dependency lines, file tables |
| `docs/system/PACKAGE-BOUNDARIES.md` | 60 K | 48 K | CI and probe narrative restates `ci.yml` and scripts; the package table can be generated |

Most package READMEs share the same pattern. The hand-kept "改动后必跑" lists should be replaced by `node scripts/affected-tests.mjs`.

## Enforceable candidates → P2 slices

Repeated rules are merged. Counts are current violations on main that a new check would have to clear first. Per the user's decision, checks must be absolute, with no baseline and no counting. Only the newly added Grit rules block CI.

| Slice | Check | Replaces text in | Current violations / caveat |
| --- | --- | --- | --- |
| P2-a type | Action input via `InferActionInput<typeof schema>`, no handler `input as X` | AGENTS.md §4, plugin-dev, 6 READMEs | 230 `input as` sites (recounted in P2) |
| P2-a type | Typed `dispatch/listen` keyed by the `dom-events.ts` registry; raw `new CustomEvent` not allowed across modules | AGENTS.md §4, design-ui, 8 READMEs | 117 files use `new CustomEvent` |
| P2-a type | `concurrent` actions get a `beforeEffect` token type needed by write APIs | AGENTS.md §4, PR template | Design needed; must keep the three C-09 exceptions |
| P2-a type | Identity (`actor_*`, `partition_id`, `project_id`) not allowed in action input types | Goals/permissions READMEs, plugin-dev | — |
| P2-b manifest-schema | Reject `version` / `compatible_from` / `upgrade_compatibility`; reject `runtime.scope: "home"` for directory plugins; reserved permission prefixes | AGENTS.md §2/§4, plugin-dev | Already enforced; see the P2 outcome below |
| P2-c boundary-check | kernel core ↛ `contextual`; workbench product ↛ `./board`; shelf ↛ `node:fs`; apps ↛ business DB; `apps/local-host/src/index.ts` no `export *`; module entries export no `*Repository/*Store` | PACKAGE-BOUNDARIES, CODE-QUALITY, kernel/workbench/shelf READMEs | Several rules were retired by decision 70 (K1–K5); bringing them back needs the new decision record |
| P2-c boundary-check | Grant/approval/TTL tables owned only by `horizontal/permissions` (through `table-owners.json`) | AGENTS.md §2, permissions README | A file-name ban on `*-authority/-policy/-grants.ts` is weak: 18 such non-test files already exist outside permissions |
| P2-d grit-lint | No `window.confirm/alert/prompt`; no `location.reload()`; loopback literals only from `contracts/platform/loopback`; no zh/en binary branches or hard-coded locale formats; no `legacy*/compat*/backfill*` identifiers; no test sleep > 500 ms | AGENTS.md §2/§3/§4, design-ui, plugin-dev, many READMEs | `location.reload` 2 files; loopback literals 12 files; legacy identifiers 0. CSS rules (raw hex, `!important`) depend on Biome Grit CSS support and need checking |
| P2-e health-check | ActionError code literal prefix = owner package (AST) | AGENTS.md §4, 8 READMEs | `tooling/gates/error-owners.json` no longer exists |
| P2-e health-check | Paths and test files cited in agent docs exist | — | Borderline under 三不写 ③ (it scans docs); needs a decision |
| P2-f settings-hook | Deny `pkill`/`killall`, bare `git stash`; ask before `git push` / `gh pr create` / vendor edits / `~/.molis-work` | AGENTS.md §1/§3, PARALLEL-DEVELOPMENT | Supplement only; the red-line text stays in AGENTS.md |
| generate | "改动后必跑" lists → `affected-tests.mjs`; HOME-DATA tables; package inventory; GLOSSARY plugin table | READMEs, HOME-DATA, PACKAGE-BOUNDARIES, GLOSSARY | — |

## P2 outcome (2026-12-08)

What landed (decision 89):

- `pnpm lint:ci` runs `tooling/gates/lint/ci/biome.jsonc` in CI (step "Lint rules that block" in the `checks` job) and in `pnpm t1`. Two Grit rules, absolute, shipping code only, zero hits today:
  - `no-window-dialog`: no `window` / `globalThis` / `self` `.confirm` / `.alert` / `.prompt`.
  - `no-compat-name`: no declared `legacy*` / `compat*` / `backfill*` name. It reads declarations only, so `document.compatMode` is not reported. Tests are left out, because they may build an old shape to prove it is refused; 25 test names would match.
- `pnpm t1` chains build, affected tests, health, boundaries, `lint:ci` and the secret scan.
- `tests/ci-check-selection.test.ts` asserts that the lint step always runs.
- Docs kept in sync: `tooling/gates/README.md`, `AGENTS.md` §3, `DEVELOPMENT-REQUIREMENTS.md`.

What the recheck dropped or found already enforced:

| Candidate | Outcome | Why |
| --- | --- | --- |
| Manifest `version` / `upgrade_compatibility` | Already enforced | Built-in Manifests are typed `PluginManifest`, which has no such field, so `tsc` refuses one. Three test fixtures still carry the dead fields: `tests/plugin-events.test.ts`, `tests/functions-authoring-actions.test.ts`, `tests/security-invariants-connection-changed.test.ts` |
| Directory plugin `runtime.scope "home"` | Already enforced | `catalogProblems` in `apps/local-host/src/plugin-registry.ts` refuses it at load. `parsePluginManifest` accepts it because sandboxed packages use it legitimately (S-80) |
| Reserved permission prefixes | Already enforced | `parsePluginManifest` calls `isReservedCapability` |
| ActionError prefix = owner package | Dropped | Prefixes name the owning service, not the package: contracts declares about 15 service prefixes and local-host 14. An absolute check needs an owner table, and decision 70 deleted `error-owners.json`. P3 fixes the AGENTS.md wording instead |
| Loopback literals only from `contracts/platform/loopback` | Dropped | About 40 hits are legitimate: URL-parse bases, Ollama and LM Studio templates, the OAuth localhost alias, Seatbelt profiles |
| No `location.reload()` | Dropped | Both hits (`language-entry.ts`, `plugin-frame/parent.ts`) are deliberate product behaviour |
| Test sleep > 500 ms | Deferred | Three hits to fix first (`plugin-platform-composition.test.ts`, `fixtures/sync-visibility-poll.mjs`, `touch-targets.ts`) |
| Handler `input as X` | Deferred to its own slice | 230 sites; it needs a typed handler-registration API first |
| Typed `CustomEvent` dispatcher | Deferred to its own slice | 117 files |
| `.claude/settings.json` ask/deny rules | Landed (user approved 2026-12-08) | Deny `pkill`, `killall`, bare `git stash` / `git stash pop`. Ask before `git push`, `gh pr create` / `merge`, `gh release`, version bumps, `vendor/` edits, and any read or write under `~/.molis-work`. This is a supplement only: the red-line text stays in AGENTS.md. `.claude/` is a new root entry, and it is the place Claude Code reads project settings from |

## Stale citations found (verified)

- `tests/cursor-skill-links.test.ts` (cited by `.cursor/rules/design-ui-skill.mdc`) is missing.
- `tests/shelf-plugin.e2e.test.ts` and three source files cited by `modules/shelf/SURFACE.md` L55/L71 are missing.
- The `public-sdk-private-dependency` guard is cited by `packages/plugin-sdk/README.md`, `PACKAGE-BOUNDARIES.md` and `SSOT-MATRIX.md`, but no script or gate implements it.
- `SECRET_SHAPES` is cited by `skills/molis-prologue-ai` but is no longer in code (the code has `HARD_SECRET_PATTERNS`).
- AGENTS.md §4 refers to `tooling/gates/error-owners.json`, which no longer exists.
- GLOSSARY has about 15 stale paths (e.g. `packages/im-ui`, `prologue-taskboard.ts`). HOME-DATA cites `horizontal/automation-recommender`. The HUGE-CLASS and EXTENSION-POINTS tables are mostly stale.

## Confidence and limits

- Confidence: high 1,093 / medium 1,670 / low 678 rows.
- `plugins/native/*` and `packages/test-kit…` READMEs (about 600 rows) were mostly defaulted to restates/condense at low confidence and not checked against code.
- The horizontal/* and packages/storage chunk uses grouped bullet ranges with approximate line numbers. Large tables in RUNTIME-MIGRATION and PACKAGE-BOUNDARIES are classified per section.
- `README.zh.md` line ranges are mirrored from `README.md` (low confidence).
- CALL-CHAINS and EXTENSION-POINTS were checked by sampling.
- Rows from `skills/molis-plugin-dev` start `evidence` with `dual-use;`. Its Home-installed parts only lose text that restates code; behavior guidance stays.
- The classification is a proposal. Deletions happen only in P3, after P2 lands the matching check, and P4 eval decides what judgment text earns its place.
