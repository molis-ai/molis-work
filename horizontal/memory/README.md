# Platform memory

`@molis-ai/molis-work-service-memory` is Molis Work's platform memory service. Running on top of Prologue Memory, it owns the memory switch and caller policy, the deterministic write gate, recall filtering/ranking/budget, where a memory was last used, candidate lifecycle, recent changes and undo, precise erase (`memory.erase`), and the independent forgetting barrier.

## Core semantics

- **Single-table model (`C-05`)**: Prologue Memory stores records in one table (`MemoryRecord`, `status: "candidate" | "active" | "disabled"`). Disable reasons come from `MEMORY_DISABLED_REASONS` (`person`, `assistant`, `expired`, `unused`, `basis-gone`); only `basis-gone` recovers automatically when its basis becomes readable again. A duplicate upkeep merged into another memory is `disabled` with `MEMORY_MERGED_REASON`, which nothing shows; it comes back only when the merge is undone and is forgotten with the memory that took it in. **The model only proposes and never approves an active memory on its own.** Coding and the assistant share this single memory model.
- **Where a memory is used (`C-11`, `S-memory-spaces`)**: every memory and suggestion names its spaces: everywhere (`["*"]`), only the personal space (`["personal"]`), or projects by id. There is one copy however many it names, and it is the only thing that decides who may read it: [src/spaces.ts](src/spaces.ts) holds the one rule for which spaces a reader binds, a round fixes them when it starts, and every read asks again (`C-09`). Only the person names a space other than the one they work in. Who may use memories at all (the assistant, plugins, one plugin, outside tools) is the permission service's (`memoryUse`), not a switch kept here.
- **Incognito**: one row for each conversation the person made so ([src/conversations.ts](src/conversations.ts)). `keeps` is asked by every way an AI keeps something (write, offer, propose, enable, learning), with when it was said, so that turning it off keeps nothing said during it. `gives` is part of the one rule for which spaces a reader binds, so a conversation without earlier memories binds none and a running round is refused at its next read. The Host settles it before a round is given anything, also in a plugin's own conversation (`conversationOpened`).
- **Cards**: a memory is on any number of cards and stays one memory; on none it is unfiled. Categories come from Manifests and from the person, whose own words and choices win; the ledger keeps only those, and what a plugin last said of a card once something is on it, so that a category outlives its plugin. A card says what belongs on it and when to look, never what is on it. An AI is given the directory of cards with something it may read here, then opens them ([src/cards.ts](src/cards.ts)). It files only where the person lets it, and a card it suggests is made when they accept the suggestion.
- **Deterministic write gate (`C-02`)**: Broad note regexes (`SECRET_SHAPES`) are removed; only Prologue's vendor-key floor (`HARD_SECRET_PATTERNS`, pre-checked via `screen().vendor_key`) refuses writes by text shape. One-off behaviors, standalone inferences, background facts and instruction-like text are never auto-promoted; only repeated preferences/conventions under allowed switches promote automatically, and inferences never override explicit statements.
- **Precise erase (`memory.erase`)**: Open only in a conversation turn started directly by the person (not scheduled/continued turns, sub-tasks, plugins, workflows or external MCP). Saves a redacted copy (`••••`) first, then purges the old entry, history, index, use records and derived text under `memoryEditCheck` (`UnifiedPermissionService`). Failures after saving the copy report `details.erase: "incomplete"` (retries reuse it); aborts after clearing report `done-unrecorded` (`C-09`).
- **Unified edit right & no version lock**: Edit, undo and batch operations check `asset:edit:memory:<id>` and save immediately. Historical automatic-write undo never overwrites a memory the person said, approved or edited.
- **Model-led learning & original-words check (`Decision 90`)**: `worthLearning` ([src/formation.ts](src/formation.ts)) checks only structure (non-empty latest turn + learning allowed), with no trigger-word list. `DO_NOT_REMEMBER` is strictly a one-way veto. [src/spoken.ts](src/spoken.ts) checks `said` deterministically against the Host's saved messages: `theirMessage` records the whole message (never excerpted), and `theirWords` requires the full message text for automatic promotion. Unmatched, ambiguous or Agent-supplied claims remain `inferred` candidates awaiting approval. Non-person inputs carry `written_by`.
- **Independent forgetting barrier & isolation (`C-11`)**: Accepted forgetting decisions are `forget` rows of `memory_pending` (`selection_mode: "related" | "exact-identities"`) and immediately block reads, history, candidates, exports, extraction and late receipts. What the person forgets one by one waits a minute as a `forget-soon` row before that decision: hidden from everyone all the while, taken back exactly as it was, and carried out when the minute is over or, after a stop, at the next start ([src/forget-soon.ts](src/forget-soon.ts)). Global “Allow remembering” (`formationAllowed` in [src/preferences.ts](src/preferences.ts)) gates all spaces. Project deletion calls `purgeProjectMemories`; whole-Home restore (`molis-work home restore`) replaces the DB, decisions included, with the snapshot.

## Where to read the code

Public entry: [src/index.ts](src/index.ts). Contract: `@molis-ai/molis-work-contracts/services/memory`. Host wiring and `/api/memory/*`: [apps/local-host/src/memory/memory-host.ts](../../apps/local-host/src/memory/memory-host.ts).

| File | Purpose |
| --- | --- |
| [src/service.ts](src/service.ts) | `MemoryService`: public facade wiring domain modules |
| [src/writes.ts](src/writes.ts) | Write gate, policy promotion, single-memory change/undo, purge, and interface signal intake |
| [src/mutations.ts](src/mutations.ts) | Edits (`update`/`restore`/`renew`/`reclassify`/`spaces`), erase, and duplicate selection/adoption |
| [src/candidates.ts](src/candidates.ts) | Candidate listing, proposal intake, acceptance, discard, and expiry |
| [src/spaces.ts](src/spaces.ts) | Which spaces a reader binds, what a plugin's AI is given, and where something new is used |
| [src/conversations.ts](src/conversations.ts) | Incognito: what one conversation leaves in memory and is given of it |
| [src/cards.ts](src/cards.ts) | Categories and cards: what plugins bring under the person's own words, what is on each, how far a card opens to a reader, the directory an AI is given, and cards in a package |
| [src/scope-commands.ts](src/scope-commands.ts) | Reading by spaces, `list`, `recall`, Run recipe, management pages, history, changes, clear, export and import |
| [src/forgetting.ts](src/forgetting.ts) | Source-link suppression, automatic promotion gate, independent forgetting (`related` / `exact-identities`), and `purgeProjectMemories` |
| [src/forget-soon.ts](src/forget-soon.ts) | Forgetting that can be taken back for a minute |
| [src/session-clear.ts](src/session-clear.ts) | What was noted in one session, its fixed cleanup, and batch disable/remove plans |
| [src/operations.ts](src/operations.ts) | One row for each request under way (its steps, fixed before Prologue is asked), recovery helpers, and the list of pending operations |
| [src/tasks.ts](src/tasks.ts) | The closed set of `memory_pending` kinds, the body each one holds, and the clear/session plan validators |
| [src/resume.ts](src/resume.ts) | Finishes accepted deletions that a stop cut short, and nothing else |
| [src/upkeep.ts](src/upkeep.ts) | Periodic upkeep, one memory and one space at a time so that none holds up the others, duplicate merging, pair resolution (`parseMemoryTidyPairs`), `readerOutcome`, and daily/catch-up upkeep scheduling (`memoryObjectKey`, `memoryUpkeepSlots`, `queueMemoryUpkeep`, `runMemoryUpkeepTask`) |
| [src/formation.ts](src/formation.ts) | Formation slots/context/sources, extraction target/draft projection (`prepareMemoryExtraction`, `projectMemoryExtractionDrafts`), and learning orchestration (`worthLearning`, `formationPending`) |
| [src/storage/memory-ledger.ts](src/storage/memory-ledger.ts), [src/storage/memory-forgetting.ts](src/storage/memory-forgetting.ts) | The tables and retention fences in `home/home.db`, and the strict form of a decision to forget |
| [src/preferences.ts](src/preferences.ts) | `formationAllowed` global gate, presets, preference layers, settings handlers, and effective preferences |
| [src/policy.ts](src/policy.ts) | Automatic approval/upkeep policy identifiers and classification checks |
| [src/change-content.ts](src/change-content.ts) | Reads the words of recent changes back from Prologue, at the version each one applied |
| [src/facts.ts](src/facts.ts) | Entry metadata conversion, visibility/expiry/applicability, provenance/view formatting, uses read from a Run's receipt, and export package parsing |
| [src/spoken.ts](src/spoken.ts), [src/text.ts](src/text.ts) | `theirMessage` / `theirWords`, `DO_NOT_REMEMBER` veto, `looksLikeInstruction`, and `fold` comparison |
| [src/support.ts](src/support.ts) | Error codes, locale/date formatting, backend port types, caller/scope utilities, and shared helpers |

## Ledger

- The ledger uses the Clean v1 idempotent baseline (`CREATE TABLE IF NOT EXISTS`, `WAL + synchronous=FULL + fullfsync=ON` on its own connection) with no runtime version-upgrade chain (`tests/memory-initialization.test.ts`). `hasMemoryLedger` inspects a private snapshot (`inspectMemoryLedgerSnapshot`) without opening the live DB or WAL/SHM.
- `memory_events` is what happened, one table for six kinds of entry: `change` (recent changes and undo), `version` (who made each version), `use`, `signal`, `source` (the messages a memory came from) and `removed` (identities gone for good). It holds no words of a memory: `saveChange` keeps only where to read them, and [src/change-content.ts](src/change-content.ts) reads them back from Prologue when changes are shown.
- `memory_cards` is the person's side of the cards: what they made, renamed, set or removed, which memories are on which card, and the name each Character had when something was kept for it.
- `memory_pending` is what is not finished, waits for the person, or may not be done again; its kinds are the closed set in `MemoryTaskKind` plus `forget`, `suggestion` and `pair`, which have their own ledger methods. A suggestion keeps a fingerprint and no words, so one the person turned down is recognised when the assistant proposes it or learning draws it out again.
- A decision to forget is its own durable commit (never inside another transaction, only with the storage owner), checked strictly on write and on read; the owner's ledger refuses to open on one it cannot read. Decisions are decoded once and shared until any connection writes (`PRAGMA data_version`). They also keep their messages from forming the memory again.
- Work a stop cut short goes on by itself: `resumeUnfinished` runs once the store is there and before each upkeep, and removes what was accepted. Nothing more is decided there: of a batch or a clear only the accepted parts are finished, and a pause that stopped halfway only gets its lines for what was already paused; the rest stays listed for the person. An erase that had saved its copy but not given the original up is there twice until it is asked again: it may have been cancelled, and after a cancel nothing more is written (`C-09`). One whose original is gone already gets its line in the log. A clear nothing accepted yet stays for the person. An edit Prologue took just before its request stopped gets its line in the log then too (`recordMissed`); for a new memory only the save itself, sent again, can say who made it.
- A request is one `operation` row, written at the latest just before Prologue is first asked to change something (`recordingBackend` sees to it), so that sending it again asks exactly the same. When it records a change its steps move into that line of the log and the row goes; a request that records no change (a duplicate, say) keeps its row for 30 days, and upkeep clears it, as it does a finished batch or clear. What a request decides is written down as it decides: an edit, a deletion or an erase the version it is about, a save that it began and which duplicate it met. Sent again after that changed, it is refused; it never decides anew.
- A `use` line is a memory in a piece of work, noted when a model answered a request that carried it (`noteUses`): the latest 20 pieces of work are kept, a late receipt turns no time back, and one about a forgotten memory is left out while the rest are noted (`tests/memory-use-receipts.test.ts`).
- Forgetting facts are checked inside the SQLite `BEGIN IMMEDIATE` transaction that writes, where no decision can be accepted, and a transaction that throws is rolled back whole (`tests/memory-forgetting-facts.test.ts`, `tests/memory-ledger-transaction.test.ts`).
- Selected disable/remove batches go through fixed preview/`mutateBatch`; scope clear and remove physically purge only after all fixed groups are accepted, surfacing missing requests/results as needing reconciliation.

## Local development

Run from the repository root (Node.js 24+ and pnpm):

```bash
pnpm --filter @molis-ai/molis-work-service-memory typecheck
pnpm --filter @molis-ai/molis-work-service-memory build
```

## Development requirements

- Owns: memory switch and caller policy, deterministic write gate, recall filtering/ranking/budget, where a memory was last used, candidate lifecycle (same-text dedup, max 3 per work, 14-day expiry), recent changes and undo, `memory.erase`, forgetting barrier, session-link cleanup and project cleanup.
- Does not own: low-level memory body storage/isolation (Prologue Memory), extraction runs (Agent Host), assistant rules, project guidance (`modules/projects`) or settings UI (Workbench).
- Public entry: `@molis-ai/molis-work-service-memory` (`src/index.ts`, exported through `dist`; no deep imports into `src/`); contract `@molis-ai/molis-work-contracts/services/memory`.
- Depends on: `@molis-ai/molis-work-contracts`, `@molis-ai/molis-work-plugin-sdk`, `@molis-ai/molis-work-storage`.
- Invariants:
  - Single-table `MemoryRecord` and `C-05` grading; model only proposes, never approves active memories. `HARD_SECRET_PATTERNS` only (`C-02`).
  - `memory.erase` restricted to direct person turns, checked via `UnifiedPermissionService`, separating `incomplete` and `done-unrecorded` (`C-09`).
  - Unified `asset:edit:memory:<id>` edit right, no version lock, undo never overwrites person-authored/approved/edited memories.
  - Deterministic original-words check (`theirMessage` / `theirWords`); untrusted self-reports stay `inferred` candidates.
  - Independent forgetting barrier (`memory_pending`), reads by the spaces a memory names (`C-11`), global `formationAllowed` floor and `purgeProjectMemories`.
  - Refusals use `memoryErrors` (`ActionError` kinds: `forbidden`, `not_found`, `conflict`, `invalid`).
- Run after a change: `node scripts/run-tests.mjs tests/memory-presets.test.ts tests/memory-initialization.test.ts tests/memory-runtime-policy.test.ts tests/memory-service.test.ts tests/memory-learning.test.ts tests/memory-upkeep.test.ts tests/memory-merged-duplicates.test.ts tests/memory-classification-edit.test.ts tests/memory-actions.test.ts tests/memory-text.test.ts tests/memory-spoken.test.ts tests/security-invariants-memory-spaces.test.ts tests/memory-scopes.test.ts tests/security-invariants-memory-runtime-policy.test.ts tests/memory-forgetting-service.test.ts tests/memory-forgetting-facts.test.ts tests/memory-unfinished.test.ts tests/memory-use-receipts.test.ts tests/memory-recall-breadth.test.ts tests/memory-vendor-keys.test.ts tests/memory-process-kill.test.ts tests/prologue-memory-run-context.test.ts tests/project-deletion-memory.test.ts tests/assistant-memory.test.ts tests/assistant-memory-error-model.test.ts`
- Related handbooks: [docs/horizontal/memory.md](../../docs/horizontal/memory.md), [specs/prologue-memory-strategy/spec.md](../../specs/prologue-memory-strategy/spec.md), [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md), [docs/system/HOME-DATA.md](../../docs/system/HOME-DATA.md).
