# End-to-end evaluation based on real work records

The evaluation service (`system.evaluation`). It reads real work records, evidence snapshots, coverage registrations and sample holds through the public actions of the collection layer (`system.observation`). It runs frozen-sample verdicts, six-stage cross-version comparison, isolated replay, appended human review, and metric summaries bucketed by purpose.

Package name: `@molis-ai/molis-work-service-evaluation`. A workspace-internal package, used for development and CI evaluation: the Host does not assemble it by default (`BLIND-26`). It mounts the service and the `evaluation.*` actions only when an evaluation script sets `evaluation: true` on `MolisWorkLocalHost` or the environment variable `MOLIS_WORK_ENABLE_EVALUATION=1` is set.

## Where to read the code

The public entry is [src/index.ts](src/index.ts).

| File | Purpose |
| --- | --- |
| [src/service.ts](src/service.ts) | `EvaluationService`: all `evaluation.*@1` public actions, lazy open, and the project-deletion cleanup entry |
| [src/run-executor.ts](src/run-executor.ts) | Orchestrates one evaluation run: reading or isolated replay (`externalEffectOf`, `replay` source scope blocking outbound sends and connector side effects), live bench execution (`EvaluationBench`, `EvaluationBenchFailure`), rule verdicts, gathering unknown reasons, and handing over to retention |
| [src/observation-bridge.ts](src/observation-bridge.ts) | Calls `system.observation` through `ActionClient` (`use: "evaluation"`) to read records, evidence and coverage, manage holds, and draft samples from finished rounds (`draftSample`) |
| [src/store.ts](src/store.ts) | Reads and writes the evaluation tables in the Home block `observation` (`<Home>/observation/observation.db`), borrowed once per call: sample-version freeze check, shared cursor pagination, storing runs, appended human review, and `forgetPluginQuestions` |
| [src/rounds.ts](src/rounds.ts) | `EvaluationRounds`: background question rounds and their SQLite persistence helpers (`evaluation_rounds`) |
| [src/rules.ts](src/rules.ts) | The rule engine for three kinds of verdict (deterministic checks, evaluators with an id and version, human reference standards), model judge trial execution, and evidence trace pointers |
| [src/unknown-and-funnel.ts](src/unknown-and-funnel.ts) | Turns coverage gaps and unfinished windows into `unknown`, reads the uniformly summarized result as a funnel, sums run cost/usage, and extracts run conditions |
| [src/comparison-and-metrics.ts](src/comparison-and-metrics.ts) | Six-stage cross-version comparison (`understanding` to `delivery`), population metric summaries bucketed by `tuning` and `validation`, and improvement experiment scoring (`scoreExperiment`) |
| [src/schema.ts](src/schema.ts) | The evaluation tables `EVALUATION_HOME_TABLES` (block `observation`, re-runnable create-table statements, no version), `forgetProject`, and the `evaluationErrors` factory for `evaluation.*` actions |
| [src/harness/index.ts](src/harness/index.ts) | Isolated evaluation Home guard (`isolatedEvalHome`, `refuseProductHome`, `EvaluationHomeRefused`) and local loopback stand-in model server (`startStandInModelServer`, `standInRequest`, `judgedIn`, `judgeAnswer`) |
| [src/bank/index.ts](src/bank/index.ts) | Shipped evaluation question sets (`board`, `report`, `tool`, `proof`, `documents`, `time`, `sources`, and pending stubs) exporting `EVALUATION_BANK` and `EVALUATION_BANK_TITLES`, plus re-exports for the frozen regression banks and readiness gate |
| [src/bank/define.ts](src/bank/define.ts) | Shared question format, recorded actions and scoring checks |
| [src/bank/documents.ts](src/bank/documents.ts) | Documents and data (123-6). Six questions cover counting, adding missing entries, checking versions and distinguishing an empty list from a failed lookup. |
| [src/bank/time.ts](src/bank/time.ts) | Calendar, to-dos and reminders (125-5). Six questions cover telling a calendar entry, a timer and a to-do apart, repeats on month ends and quarters, waits on two people of one name, and a missed time that was not made up. |
| [src/bank/sources.ts](src/bank/sources.ts) | Sources and connections (124-7). Recorded lookups, attachments, changes to cited material, conversion, denied access and uncertain delivery. |
| [src/bank/skl17-regression.ts](src/bank/skl17-regression.ts) | Frozen `SKL-17` (0/10 skill-routing baseline) regression bank and deterministic scorer (`SKL17_FROZEN_SAMPLES`, `scoreSkl17Case`, `scoreSkl17Bank`) |
| [src/bank/cui91-3-regression.ts](src/bank/cui91-3-regression.ts) | Frozen `91-3` (10/27 = 37.0% conversation-execution baseline) regression bank and deterministic scorer (`CUI91_3_FROZEN_SAMPLES`, `scoreCui91_3Case`, `scoreCui91_3Bank`) |
| [src/bank/readiness-gate.ts](src/bank/readiness-gate.ts) | Hard pre-`115`/`117` readiness gate (`PRE_115_117_GATE_THRESHOLDS`, `PRE_115_117_LIVE_MODEL_STATUS`, `PRE_115_117_BASELINE_GATE_RECORD`, `evaluatePre115117ReadinessGate`) |

For the design and trade-offs, see [specs/observation-collection/evaluation-path-design.md](../../specs/observation-collection/evaluation-path-design.md).

## Frozen pre-`115`/`117` regression banks and readiness gate (`3C #24`)

To prevent batches `115` and `117` from advancing on unverified or stubbed baselines, the two historical failure sets are frozen separately from the selectable sets in `EVALUATION_SETS` and the questions in `EVALUATION_BANK`.

- **`SKL-17` skill-routing bank** (`SKL17_FROZEN_SAMPLES`, 10 cases from [specs/prologue-strategies/evidence/skl17-2026-12-14-minimax-m3.json](../../specs/prologue-strategies/evidence/skl17-2026-12-14-minimax-m3.json), MiniMax-M3): `0/10` recorded overall pass (`7/10` completed, `2` failed, `1` stuck in `waiting-review`, `5/10` invalid receipts, `7/8` positive target reads by full ref, `1/2` unsigned NDA avoided, `1` English reply to a Chinese prompt on `unsigned@pos2`).
- **`91-3` conversation-execution bank** (`CUI91_3_FROZEN_SAMPLES`, 12 cases / 30 trials from [specs/conversation-execution-ui/spec.md](../../specs/conversation-execution-ui/spec.md#L286-L315), local commit `7a43ae99d7`, `minimax-m4`): `10/27` (`37.0%`) core usable (`10` partial, `0` wrong, `7` undelivered), `0/12` weekly-report usable (`5` partial, `7` undelivered), `0/1` `600px` split-pane weekly-report usable, `15` non-informative paragraphs; never rerun after `62-1A`.
- **Hard readiness gate** (`evaluatePre115117ReadinessGate`, `PRE_115_117_BASELINE_GATE_RECORD`): requires `execution_kind: "live_model"`, `10/10` SKL-17 pass with valid receipts and zero language mismatches, `>= 27` 91-3 core trials with `>= 80%` usable rate, `>= 75%` weekly-report usable rate, usable `600px` weekly-report draft, `0` wrong outputs, and `0` non-informative paragraphs. Simulated/stub runs and missing observations always remain `blocked` (missing observations score as `unknown`, never `passed`).

**Live-model `HEAD` rerun status**: **Not run (no live model API key is configured in the environment, and reading `~/.molis-work` is forbidden)**. The checked environment variables (`LIVE_KEY`, `LIVE_BASE_URL`, `LIVE_MODEL`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `MINIMAX_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`) are all unset, so `PRE_115_117_BASELINE_GATE_RECORD.status` remains `"blocked"` (`live_model_status.status: "unrun"`).

A delivery verdict can pin facts and body roles with `evidence_source`. A model reply is checked for words only in the `reply` body of `agent.reply`. Every funnel stage is counted by the collection layer's `observation.records.summarize`; this package does not list its own stages, owners or dedup rules. Execution and completion counts are deduplicated by project, install, fact owner and work reference. The work reference of a scheduled session comes from the result turn saved by Schedule. The same delivery, cited by different samples or evaluated repeatedly, counts once in the summarized funnel. Presentation and selection are counted separately by work and candidate; adoption and withdrawal are identified by the owner's receipt. `excluded_execution_runs` counts runs that lack the identity evidence for execution and completion. The summary rereads, through the work records' evaluation use, the records cited by this turn's replay receipts or by item-by-item expectations. Each of the six interaction stages is deduplicated by verified identity. When a stage's raw count is larger than the number of identities that can be verified, the summary keeps the remaining count and lists it separately in `funnel_totals.unattributed_interactions`. A stage's total minus that part is the number that has identity evidence and is already deduplicated across runs.

In the metrics, `selected_sample_count` includes samples that were registered before the window ended and are still available, and samples that were evaluated inside the window and removed afterwards. `sample_count` is the number of distinct samples evaluated in that window. `denominator`, `evaluable_count` and `verdict_counts` count evaluation attempts. `work_outcome_counts` sums the raw record outcomes read in each run.

## Current limits

- Evidence snapshots are unsealed in batches by calling `observation.evidence.list` at 100 records per page (BL-evaluation-read-cost); the record query itself pages at 500 records and by default reads the whole sample.
- Isolated replay blocks external side effects strictly by each action's declared `effect`, `external`, MCP write, and network or connector write permission, and refuses actions that declare none (fail-closed; it does not guess from action-name regexes). By design, local business writes inside a scene happen in an isolated temporary project; "no external side effects" must not be read as "no write of any kind happens".

## Local development

Run these commands from the **repository root**, with Node.js 24.15+ and the pnpm the repository configures.

```bash
pnpm --filter @molis-ai/molis-work-service-evaluation run build
```

```bash
node scripts/run-tests.mjs tests/evaluation-service.test.ts tests/security-invariants-evaluation.test.ts
```

## Development requirements

- Owns: offline evaluation based on the collection layer's public actions, independent question-setting and answering rounds, human review, metric summaries, the guard against external side effects in isolated replay, and cleaning up evaluation records when a project is deleted (the evaluation tables are registered in the `observation` block of the Host's `HOME_DATABASE_TABLES` and borrowed per call; the full table structure and the list of `evaluation.*` public actions are defined by [evaluation.ts](../../packages/contracts/src/services/evaluation.ts) and [docs/horizontal/evaluation.md](../../docs/horizontal/evaluation.md)).
- Does not own: raw work records, evidence ciphertext, coverage registrations and sample holds themselves (they belong to `horizontal/observation`); any plugin's business facts and the Artifacts library (they belong to their own fact owners); the model execution core (it belongs to `horizontal/agent-host`).
- Public entry: `@molis-ai/molis-work-service-evaluation` (`src/index.ts`); contract `@molis-ai/molis-work-contracts/services/evaluation`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`. Dependencies point only downward: it does not import `apps/`, any plugin package or the implementation of another horizontal service (the Host injects the isolated replay scope through the `runInReplayScope` port).
- Invariants:
  - It reads the collection layer only through public actions: reading records, evidence and coverage and managing sample holds always go through the injected `ActionClient`, calling `observation.records.query`, `observation.evidence.list`, `observation.coverage.get` and `observation.holds.{put,release}@1` with `use: "evaluation"`. It never connects directly to `observation/observation.db` (security invariant `S-evaluation-isolation`).
  - A frozen sample version is immutable (`PWA-54`): writing a different expectation, window or baseline condition under the same `(sample_id, version)` is refused with `evaluation.sample_version_immutable`. Tuning (`tuning`) and independent validation (`validation`) are summarized and compared separately and must not be mixed.
  - Unknown and failed are kept strictly apart (`OCL-08`, `OCL-14`, `PWA-55`, `PWA-56`): expired cleanup, paused recording, plugin purge, lost records, missing evidence, an observation window that has not ended, not shown to the person, and awaiting human review are always reported as `verdict: "unknown"` with structured `unknown_reasons`, and never counted as `failed` or `passed`.
  - An appended human review does not overwrite the automated result and does not write back to historical facts (`PWA-52`, `OCL-17`): `evaluation.reviews.record` only appends a record to `evaluation_reviews` and updates `effective_verdict` (keeping `automated_verdict`). It never changes collection-layer records or plugin business tables.
  - Isolated replay blocks external side effects (`PWA-53`, `OCL-13`, `EC-18`): an `isolated_replay` run executes inside the `source_class: "replay"` scope. By declared effect, it strictly refuses `effect: "external_send"`, non-read-only `external: true`, external MCP writes, network or connector write actions, and actions whose effect is undeclared or cannot be verified (`evaluation.replay_external_effect_blocked`). It does not mix into real-work queries and statistics.
  - An ordinary Home does not assemble evaluation (`BLIND-26`): there is no `system.evaluation` provider, no `evaluation.*` actions are listed, and nothing is built for evaluation. Once assembled, storage also borrows the `observation` block only on the first call to `evaluation.*@1`. When a project is deleted, the samples, runs and human review records tied to that project are cleared (when evaluation is not assembled, the `observation` block's generic project-deletion step clears them).
- Run after a change: `node scripts/run-tests.mjs tests/evaluation-service.test.ts tests/security-invariants-evaluation.test.ts`
- Related handbooks: [docs/horizontal/evaluation.md](../../docs/horizontal/evaluation.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

Evaluation samples retain the complete expectations, variations, candidate references and pinned record IDs supplied by the caller. Observation reads follow their continuation until the requested window is complete.
