# Why an Assistant round that looks things up outgrew its context (2026-12-22)

Follow-up to the 2026-12-21 baseline, in which 21 of 33 abnormal stops were `CONTEXT_BUDGET_EXCEEDED` in a 120,000-token window.

## How it was measured

The shipped questions ran in their own rooms (`answerInRoom`) against a local scripted model that does what the live model did: it pages
through the capability directory, then reads sources four at a time. The SDK's window check was wrapped in memory to write down what the
context held. All counts are the SDK's own conservative ones (UTF-8 bytes ÷ 3.5 × 1.1), the ones it decides by. No live model was used:
the account's token plan was exhausted.

## What filled the window at the moment of failure

`bank.board.two-in-one` on main, 17th model request, one compaction done before it. `bank.proof.goal` and `bank.report.investor` gave the
same picture (120,511 and 120,331 tokens).

| Part | Tokens | May compaction take it? |
| --- | ---: | --- |
| Capability directory, 7 pages (396 capabilities) | 91,168 | no |
| Tool definitions (23) | 15,787 | not history |
| System prompt, fixed and per-round part | 6,309 | not history |
| Refused reads (33) | 4,455 | no |
| The Assistant's tool calls (16) | 2,314 | no |
| Working snapshot of the compaction | 407 | replaced each time |
| Successful reads (3) | 76 | no |
| The person's message | 30 | no, by design |
| **Total** | **120,529** | |

Everything the round had looked up was held as "must stay". Compaction ran, and had nothing to take.

## Causes

1. **Lookups were registered so that they could never leave (Work, fixed).** The gateway's `find-capabilities` and `read-capability`, the
   fixed action tools and the text reader did not declare `idempotent`, on the belief that identical calls would then be answered from an
   earlier result. In the SDK a `read` never reaches the replay table; for a `read` the word only says whether an older result may be compacted.
   Until 2026-12-04 these reads were compacted and a test said so; the SDK swap of #2536 turned that around for fear of replay.
2. **One refused call holds its whole step (SDK, open).** `compactionProjection` keeps every result of a step in which any call failed, a
   failed read included. The baseline had many refused arguments. With one refused read beside each directory page, the fixed build still
   peaks at 117,441 tokens.
3. **A finished round's working snapshot never reaches the next round (SDK and Work, open).** The SDK binds the saved snapshot to the
   round's character and mounted materials. Work registers both anew each round, so the snapshot never matches, the next round replays every
   lookup whole, and the SDK does not compact before a round starts. After a round with heavy lookups the next message cannot start.

The directory is long (about 13,000 tokens a page), but that alone does not end a round once its pages can leave. How far the conservative
count is above the provider's own was not measured.

## Before and after, scripted model

| Case | Before | After | After, with cause 2 also changed (in memory only) |
| --- | --- | --- | --- |
| Directory, then reads | fails at 120,529 | finishes, peak about 47,000 | — |
| A refused read beside every second page | not run | finishes, peak 87,456 | finishes, peak 47,050 |
| A refused read beside every page | not run | first round finishes, peak 117,441 | first round finishes, peak 46,967 |
| The next message of such a conversation | not reached | refused, now said as too long | refused |

`tests/assistant-context-lookups.test.ts` holds the first and last rows.

## Proposed SDK changes

- In `compactionProjection`, let a failed result hold its step only when the call was not a repeatable read:
  `record.failed && record.rereadable !== true`. Record `rereadable` on failed reads too, and use the same rule in `historyWithCheckpoint`.
- Before a round starts, compact a conversation that does not fit instead of refusing the start; or bind the saved snapshot to what decides
  the authority rather than to identifiers that are new each round.
- Say in `ToolRegistration.idempotent` that a `read` is never replayed, or give "may be read again" a field of its own.

## Live comparison

Not done. The shipped questions still have to be run three times each with `minimax-m4` and compared with the baseline (12 of 41).
