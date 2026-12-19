# Recording the work process as work records

The collection layer. It records manual operations, action calls, every kind of AI, workflows, scheduled runs and background executions one by one as work records, with evidence snapshots and coverage registrations. It tells apart real, first read, catch-up read, import, trial, replay, demo and system check. It only records what happened. It decides no business, and it changes no owner's data.

Package name: `@molis-ai/molis-work-service-observation`. A workspace-internal package, assembled and used by the Host.

## A typical call

When an action call ends, the kernel's settlement tells the exit about the call (`CallReports.observed`). The Host hands it to `ObservationLayer.observed`. By rule it picks one `action.call` record and puts it in an in-memory queue. A call refused before the handler started keeps only who, which action and the error code. A failure after the handler started never keeps content. A success keeps the input and the result (a read on the person's own page keeps only a summary of the result). The queue writes one batch every 250 milliseconds or once 200 entries pile up. Only in this batch are redaction, the keyed digest, compression and encryption done; the same content is stored once, and the coverage registration is updated at the same time. A batch that cannot be written is recorded as a "lost" span by coverage row, and the call that was recorded completes as usual.

When a task starts, a platform service takes a recorder with `sink(service).bind(origin)` and can then `record(fact)` at any time. The shell and plugins report facts under their own prefix through the system action `observation.report`. The services connected today: every Agent turn (the run projection of agent-host), scheduled wake-ups, the result turns that Schedule saves for a scheduled session (task and turn references), grant changes (folder grants, MCP grants; consent carries its own history and is not stored again), connector pulls (split into first read and catch-up read by cursor), every write the assistant panel makes to a piece of work, every handoff of Workflows (the plugin reports under its own identity), and the shell's UI stages (the object shown, the stay time per minute, the candidates and order presented, find and locate). The whole Onboarding adoption sits in the source scope "user import". An action that declares `draft: true` (a draft the person has not sent) records only that it was saved, with no input or result. For the full list and the gaps see `coverage-plan.ts`, which `tests/observation-coverage-plan.test.ts` checks against the code.

## Where to read the code

The public entry is [src/index.ts](src/index.ts).

| File | Purpose |
| --- | --- |
| [src/service.ts](src/service.ts) | `ObservationLayer`: the exit, the services' sink, all `observation.*@1` public actions, expiry cleanup, and the entries for project deletion and clearing plugin data |
| [src/records.ts](src/records.ts) | Builds one record from the trusted context: owner, entry, source class, redacted detail |
| [src/exit.ts](src/exit.ts) | What an action call records (the exit table of design §7) |
| [src/attempt-scope.ts](src/attempt-scope.ts) | The tool-attempt scope `withToolAttempt`: records inside the scope automatically carry the run and tool ids, and an action issued before the tool ended counts as the tool's however late it ends |
| [src/failure-class.ts](src/failure-class.ts) | Derives the failure class from the error code and does not read the error text |
| [src/summary.ts](src/summary.ts) | `observation.records.summarize`: the only place that counts work records, one SQL query per class of totals. The Host supplies rates and local model status for cost and cache savings via `ObservationEnvironment.modelBilling` |
| [src/report.ts](src/report.ts) | `observation.report`: reporter, prefix, per-call and daily limits, pause short-circuit |
| [src/read-actions.ts](src/read-actions.ts) | `observation.records.query`, `evidence.get`, `evidence.list`, `coverage.get`: queries, incremental cursors, evidence unsealing, object resolvability checks |
| [src/management-actions.ts](src/management-actions.ts) | `observation.settings.get/set`, `space.get`, `cleanup.preview/apply`: pause / resume, use switches, retention period and manual cleanup |
| [src/holds.ts](src/holds.ts) | `observation.holds.put/release/list`: registering and releasing evaluation sample holds, listing them, and computing the effective hold records |
| [src/access.ts](src/access.ts) | The person check, the immediate block by a use switch (`use_disabled`) and the cross-project read boundary (S-observation-records) |
| [src/classification.ts](src/classification.ts) | The five record classes (`user`, `ai`, `content`, `flow`, `present`) and the pure functions for coverage grouping |
| [src/cleanup.ts](src/cleanup.ts) | Manual and automatic expiry cleanup: preview, single-transaction delete, reclaiming unreferenced snapshots, recording `expired` gaps |
| [src/space.ts](src/space.ts) | Actual usage by record kind + evidence snapshot + project, and the state of the capacity reminder line |
| [src/management-state.ts](src/management-state.ts) | Pause, use switches, retention period, capacity reminder line and the record state computation in `writer_state` |
| [src/writer.ts](src/writer.ts) | The queue, write batches, read merging, coverage registration, gaps, the daily quota, the pause gate and unexpected exit |
| [src/evidence.ts](src/evidence.ts) | Evidence snapshots: redaction, HMAC digest, gzip, encryption, reclaiming |
| [src/keys.ts](src/keys.ts) | The evidence key and the digest key in the Home's key store |
| [src/lifecycle.ts](src/lifecycle.ts) | Project deletion and clearing plugin data |
| [src/queries.ts](src/queries.ts) | Low-level database read helpers |
| [src/coverage-plan.ts](src/coverage-plan.ts) | Which entries and facts this version connects (`OBSERVATION_COVERAGE_PLAN`) |
| [src/source-scope.ts](src/source-scope.ts) | The source scope `withObservationSource` |
| [src/schema.ts](src/schema.ts) | The create-table statements of the collection layer's tables (Home block `observation`, `<Home>/observation/observation.db`), re-runnable and unversioned; registered in `OBSERVATION_HOME_TABLES` in `src/lifecycle.ts` (including `forgetProject`, the rows deleted when a project is deleted) |

For the design and trade-offs, see [specs/observation-collection/contract-design.md](../../specs/observation-collection/contract-design.md).

## Local development

Run these commands from the **repository root**, with Node.js 24.15+ and the pnpm the repository configures.

```bash
pnpm --filter @molis-ai/molis-work-service-observation build
```

```bash
node scripts/run-tests.mjs tests/observation-layer.test.ts
```

## Development requirements

- Owns: work records, evidence snapshots, coverage registrations and gaps, the report action `observation.report`, the history query and evidence read actions (`records.query`, `evidence.get`, `evidence.list`, `coverage.get`), the unified summary `records.summarize`, linking tool attempts to actions, the record management and cleanup actions (`settings.get/set`, `space.get`, `cleanup.preview/apply`), the evaluation sample hold actions (`holds.put/release/list`), use switches, pause / resume, automatic and manual cleanup (with the hold exemption), space usage and the capacity reminder, the source scope, and cleanup on project deletion and clearing plugin data.
- Does not own: any business fact (each owner's own); evaluation sample expectations, scoring and comparison runs (they belong to `horizontal/evaluation`).
- Public entry: `@molis-ai/molis-work-service-observation` (`src/index.ts`); contract `@molis-ai/molis-work-contracts/services/observation`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk` (only `defineAction` and `redactSecrets`), `@molis-ai/molis-work-storage` (creating the database and local body protection). Dependencies point only downward: it does not import `apps/`, any plugin package or the implementation of another horizontal service; the Host only assembles this package.
- Invariants:
  - A record never throws into, waits for or slows down the thing it records: enqueueing only appends, and reading the database, encryption and writing to disk all happen in the write batch. A failed write is recorded as a gap (OCL-15).
  - Owner, identity, project and entry come only from the trusted context. A writer may write only facts under its own prefix, and the shell only through the route where the Host issues the entry credential (security invariant `S-observation-records`).
  - Read actions strictly keep the cross-project boundary (S-observation-records) and the use switch (OCL-11): an audience that is not the person may read only the current project's context and may not cross projects or use `lookback`. After any use is closed, queries and evidence reads by an already cached `record_id` are refused at once with `observation.use_disabled`.
  - The summary and the detail use the same filter and the same permissions. Who can prove which outcome, and by what it is counted, is written only in the contract `observation-summary.ts`, and consumers neither list their own names nor add up by themselves. What cannot be told apart or cannot be read is listed separately, not filled with zero, and not paired by time or name.
  - Statistics are off by default and available only to the person. Use the rates from the Host’s model settings. With no `modelBilling`, every model’s price is unknown. A missing price cannot establish free use or savings.
  - A tool id is written only by a scope or a platform service. A same-named field that a plugin or the shell writes in `detail` is dropped. When reporting inside the scope of a turn, the run id follows the scope, and a `work.run_id` a plugin writes does not count. Outside a scope, it is only the owner's own claim.
  - The management and cleanup actions are open only to the person (`user`). Cleanup deletes only work records and unreferenced snapshots and records an `expired` gap, and never deletes the original business content. After the capacity reminder line is reached, it only reminds: it neither deletes records automatically nor blocks writes (OCL-12).
  - A call refused before the handler started keeps only a minimal row; any failure after the handler started stores no input or result (S-12, S-18).
  - Evidence is redacted before it is stored, the digest is keyed, and the body is encrypted. The key lives only in the Home's key store.
  - Each missing reason owns one thing: `expired` and `purged` are written only by this package.
  - No always-open connection (113-4 ② item 9): the writer borrows the Home block `observation` once per batch and finishes the writes in one `homeTransaction`. Read and write actions borrow synchronously through `withDatabaseForAction`; the grant and project checks that have to wait sit between two borrows, and a borrow never `await`s. `writer_state.open` records this run, set to 1 on the first borrow and to 0 on `close()`. When the database cannot be opened it retries with backoff, and that batch is recorded as a gap.
  - Every kind of fact the coverage plan calls "complete" has code writing it, and every service sink the Host connects is in the plan (`tests/observation-coverage-plan.test.ts`).
- Run after a change: `node scripts/run-tests.mjs tests/observation-layer.test.ts tests/observation-management.test.ts tests/observation-evaluation-holds.test.ts tests/observation-coverage-plan.test.ts tests/observation-summary.test.ts tests/observation-attribution.test.ts tests/security-invariants-observation-records.test.ts`; for changes to the shell reports or the Workflows handoff, add `tests/observation-shell-stages.test.ts tests/observation-workflow-steps.test.ts`
- Related handbooks: [docs/horizontal/observation.md](../../docs/horizontal/observation.md); for the general requirements see [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md).

The Host injects Storage's Keychain cached mode for the digest and seal of automatic collection: a local list or closing the app never asks for an unlock on its own. When the original key is not obtained, the existing `not_obtained` / `unavailable` metadata is recorded, and unknown content takes no part in read merging. A later legitimate unlock only resumes collecting new records and does not write old body text back. An explicit `evidence.get` unsealing still goes through the original credential access, and the HMAC and ciphertext protection stay the same. For the regressions see QEA-88/89 (`tests/secret-store-keychain-retry.test.ts`, `tests/observation-layer.test.ts`).

A report keeps its full fact list, subjects, detail fields, and evidence. Redaction runs before storage. Explicit digest-only records retain their original handling. There is no daily reporter quota. The observation store enforces the L5-15 64 MiB total disk rolling cap (`OBSERVATION_LIMITS.max_disk_bytes`) plus default 90-day rolling retention cleanup (`DEFAULT_RETENTION_MODE = "90"`). Credential redaction scans unmatched PEM delimiters in one pass.
