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
2. **One refused call holds its whole step (SDK, fixed in Prologue #268).** `compactionProjection` keeps every result of a step in which any call failed, a
   failed read included. The baseline had many refused arguments. With one refused read beside each directory page, the Work fix alone
   still peaked at 117,441 tokens.
3. **A finished round's working snapshot never reaches the next round (consequence fixed in Prologue #268).** The SDK binds the saved snapshot to the
   round's character and mounted materials. Work registers both anew each round, so the snapshot never matches, the next round replays every
   lookup whole, and the SDK did not compact before a round started. After a round with heavy lookups the next message could not
   start. It now starts and compacts first. The binding is an authority boundary and is unchanged, so a long conversation pays for a
   compaction each round.

The directory is long (about 13,000 tokens a page), but that alone does not end a round once its pages can leave. How far the conservative
count is above the provider's own was not measured.

## Before and after, scripted model

| Case | Before | Work fix only | With the SDK of Prologue #268 |
| --- | --- | --- | --- |
| Directory, then reads | fails at 120,529 | finishes, peak about 47,000 | finishes |
| A refused read beside every second page | not run | finishes, peak 87,456 | finishes, peak 47,050 |
| A refused read beside every page | not run | first round finishes, peak 117,441 | finishes, peak 54,111 |
| The next message of such a conversation | not reached | refused | sent after a compaction |

`tests/assistant-context-lookups.test.ts` holds the first and last rows; `packages/sdk/test/compaction-lookups.live.test.ts` in Prologue
holds the refused reads.

## Live comparison

The 15 questions of the baseline, three times each on main and on this change, with `deepseek-flash` answering and judging
([every trial](assistant-context-overflow-2026-12-22-deepseek-flash.json)). The MiniMax baseline (12 of 41) is another model and cannot be
compared with these numbers; the MiniMax account had no quota left.

| | Before | After |
| --- | ---: | ---: |
| Rounds that outgrew the context | 4, in 3 trials | 0 |
| Passed, of the trials measured | 18 of 43 | 16 of 45 |
| Passed, the 12 questions that need looking up | 9 of 34 | 7 of 36 |
| Rounds that ran into the turn limit | 0 | 2 |
| Model requests | 693 | 965 |
| Tokens | 32.5 million | 30.1 million |

- **The overflow is gone; the answers did not get better.** The difference in passes is within chance (p = 0.66).
- **The model looks things up again.** The capability directory was started over 58 times instead of 35, and the same input was sent again
  204 times instead of 133. That is the price of letting old lookups go, and the likely reason for the extra requests and the turn limits.
- **Two failures of `bank.tool.reassign` are the question's.** The change was made twice. The recorded task list still names the old
  person after the change, so the model, which cited the first receipt, tried once more. The receipt had not been lost.
- Most failures on both sides are the same: the question's own source was not found among about 440 capabilities, or the Assistant asked
  for facts instead of drafting.
