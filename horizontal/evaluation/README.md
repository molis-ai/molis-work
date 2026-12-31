# End-to-end evaluation based on real work records

The evaluation service (`system.evaluation`). It reads real work records, evidence snapshots, coverage registrations and sample holds through the public actions of the collection layer (`system.observation`). It runs frozen-sample verdicts, six-stage cross-version comparison, isolated replay, appended human review, and metric summaries bucketed by purpose.

Package name: `@molis-ai/molis-work-service-evaluation`. A workspace-internal package, used for development and CI evaluation: the Host does not assemble it by default (`BLIND-26`). It mounts the service and the `evaluation.*` actions only when an evaluation script sets `evaluation: true` on `MolisWorkLocalHost` or the environment variable `MOLIS_WORK_ENABLE_EVALUATION=1` is set.

## Where to read the code

The public entry is [src/index.ts](src/index.ts).

| File | Purpose |
| --- | --- |
| [src/service.ts](src/service.ts) | `EvaluationService`: all `evaluation.*@1` public actions, lazy open, and the project-deletion cleanup entry |
| [src/run-executor.ts](src/run-executor.ts) | Orchestrates one evaluation run: reading or isolated replay (`externalEffectOf`, `replay` source scope blocking outbound sends and connector side effects), live bench execution (`EvaluationBench`, `EvaluationBenchFailure`), rule verdicts, gathering unknown reasons, and handing over to retention |
| [src/observation-bridge.ts](src/observation-bridge.ts) | Calls `system.observation` through `ActionClient` (`use: "evaluation"`) to read records, evidence and coverage, manage holds, draft samples from finished rounds (`draftSample`), and name the memories a round was handed (`memoriesGiven`) or say that looking for them failed (`recallFailed`) |
| [src/store.ts](src/store.ts) | Reads and writes the evaluation tables in the Home block `observation` (`<Home>/observation/observation.db`), borrowed once per call: sample-version freeze check, shared cursor pagination, storing runs, appended human review, and `forgetPluginQuestions` |
| [src/rounds.ts](src/rounds.ts) | `EvaluationRounds`: background question rounds and their SQLite persistence helpers (`evaluation_rounds`) |
| [src/rules.ts](src/rules.ts) | The rule engine for three kinds of verdict (deterministic checks, evaluators with an id and version, human reference standards), model judge trial execution, and evidence trace pointers |
| [src/unknown-and-funnel.ts](src/unknown-and-funnel.ts) | Turns coverage gaps and unfinished windows into `unknown`, reads the uniformly summarized result as a funnel, sums run cost/usage, and extracts run conditions |
| [src/comparison-and-metrics.ts](src/comparison-and-metrics.ts) | Six-stage cross-version comparison (`understanding` to `delivery`), population metric summaries bucketed by `tuning` and `validation`, and improvement experiment scoring (`scoreExperiment`) |
| [src/schema.ts](src/schema.ts) | The evaluation tables `EVALUATION_HOME_TABLES` (block `observation`, re-runnable create-table statements, no version), `forgetProject`, and the `evaluationErrors` factory for `evaluation.*` actions |
| [src/harness/index.ts](src/harness/index.ts) | Isolated evaluation Home guard (`isolatedEvalHome`, `refuseProductHome`, `EvaluationHomeRefused`) and local loopback stand-in model server (`startStandInModelServer`, `standInRequest`, `judgedIn`, `judgeAnswer`) |
| [src/bank/define.ts](src/bank/define.ts) | Shared question format, recorded actions and scoring checks |
| [src/words.ts](src/words.ts) | The one shape a stored reason has: a dictionary key and its arguments |
| [src/bank/documents.ts](src/bank/documents.ts) | Documents and data (123-6). Seven questions cover counting, adding missing entries, checking versions, distinguishing an empty list from a failed lookup, and saying what a refused read leaves unknown. |
| [src/bank/matters.ts](src/bank/matters.ts) | Multi-turn matters kept in memory (116-4). Eighteen questions cover keeping what failed alongside what worked across turns, keeping interleaved matters separate, and refusing to invent facts or retain incognito/unremembered items. |
| [src/bank/memory.ts](src/bank/memory.ts) | Using memory (116-4). Twenty-one questions in rooms seeded with the person's memories, and the memories each cannot do without (`EVALUATION_BANK_NEEDS`). |
| [src/bank/sources.ts](src/bank/sources.ts) | Sources and connections (124-7). Recorded lookups, attachments, changes to cited material, conversion, denied access and uncertain delivery. |
| [src/bank/studio.ts](src/bank/studio.ts) | Having a plugin made from one message and using it (114-3b). Eight questions, run by name; each judges what the plugin gave back apart from what the Assistant said. |
| [src/bank/surfaces.ts](src/bank/surfaces.ts) | Arranging the home from a conversation (121-3). Three questions cover picking what matters from what is offered, saying that something is not offered, and changing only what was asked. |
| [src/bank/time.ts](src/bank/time.ts) | Calendar, to-dos and reminders (125-5). Six questions cover telling a calendar entry, a timer and a to-do apart, repeats on month ends and quarters, waits on two people of one name, and a missed time that was not made up. |

A holdout (`holdout_ood`) question stays one only while nothing has been tuned on it: once its result has been used to change a prompt or the code, it becomes a `tuning` question under a new version, and a fresh one takes its place.

For the design and trade-offs, see [specs/observation-collection/evaluation-path-design.md](../../specs/observation-collection/evaluation-path-design.md).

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
