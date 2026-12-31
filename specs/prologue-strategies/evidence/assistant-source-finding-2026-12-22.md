# Why the Assistant does not find the source it needs, and keeps looking after it has read it (2026-12-22)

Follow-up to the 21 live trials of `117-3` (`deepseek-flash`, 1,000,000-token window) and to the
[context overflow](assistant-context-overflow-2026-12-22.md) work. The causes come from reading the recorded trials
(step dump `assistant-source-finding-2026-12-22-steps.json`, archived in Git history `a45ddf09fc`) against the code. A step is named `round/question/skills #step`, from 0.

## What the Assistant was shown

- **The directory was a list of bare ids.** 392 capabilities in 129 groups, 25,468 characters. A plugin appeared as its UUID, with no name. No
  entry said what it reads. `1/daily/off #0` read all of it. The source it needed was there as
  `{"provider_id":"4a5c1c2e-…5d06","effect":"read","capability_ids":["changes.recent","waiting.list"]}`; its name (项目动态) and "Read what
  changed in this project recently…" were not.
- **`find-capabilities` had the words, but could only be paged from the start.** 399 entries, 83 on the first page of 65,264 bytes, then about 45
  a page, in the order of provider ids: UUIDs first, every `system.*` provider last. It took no provider. The round's own instruction to
  "verify the exact provider and capability with find-capabilities" could not be followed for one capability without paging to it. The 21
  trials made 107 such calls.
- **So inputs were guessed.** The first call of `mainline.line.read` failed in 12 of the 13 trials that made one.

## 1. Did it read the entry it needed?

Yes, nearly always, and did not recognise it. The nine trials of the three daily-report questions, whose source is `changes.recent`:

| What the round had seen of `changes.recent` | Trials | Then called it |
| --- | ---: | --- |
| Only its bare id, all through | 3 (`1/daily/off`, `1/daily-quiet/on`, `2/daily-quiet/on`) | 0 |
| Its bare id first, its description later, not called in between | 5 | 4, each within two steps of the description: `1/daily/on #24→25`, `1/daily-quiet/off #8→9`, `1/daily-gap/on #15→16`, `2/daily/on #11→13`. Never: `1/daily-gap/off` (#29) |
| Called from its bare id | 1 (`2/daily-gap/on #7`) | yes |

Where the id says what it holds, the id was enough: `signups.weekly` was called from the directory alone (`1/week-so-far/on #2`), and `rota.read`
too (`2/resume-latest/on #2`). **Cause: the directory (Work). Fixed here.**

## 2. Why the same things were read again

261 successful reads repeated an earlier one of the same round (for a text, at least half of the range had been read before).

| The earlier result | Read again | Of these, at least 4 model turns later | Mostly |
| --- | ---: | ---: | --- |
| 512 bytes or more | 196 | 165 | capability directory 61, methods 43, first page of `find-capabilities` 28, readers 18, Skill bodies 11 |
| Under 512 bytes | 65 | 45 | empty searches: artifacts, characters, schedule |

(Turns are estimated from steps ÷ model requests.) They were 35% of all bytes read.

- **Large results had been taken away.** The SDK replaces every repeatable read of 512 bytes or more with "observation compacted … call it again if
  you need it" once it is 4 to 7 turns old. It goes by turns, not by room: these rounds averaged at most 51,500 input tokens a request, and the
  Assistant's own compaction starts at 400,000 for this window. Until #3705 the Assistant's reads were not registered as repeatable and stayed. A loopback
  round with a 1,000,000-token window reproduces it: after twelve reads of 23 KB, the oldest are gone.
  A Skill's text goes the same way, "read each source once, then stop" included. **Cause: the SDK's default. Fixed for large windows, see below.**
- **Small results had not been taken away.** They were in front of the model and it asked again. **Cause: the model.**
- **Going on after the source was read is the model's too.** Every answer of the questions' own sources was under 512 bytes, so it stayed.
  `1/daily-quiet/off` read both sources at #9 and #10, made 49 more calls and then asked the person for the content.
  `1/resume-choose/off` had the tasks at #38 and went on for 58 steps to the turn limit.

## 3. What a refusal said

- The model read `HOST_RESPONSE_INVALID: recorded_capability.failed`: the owner's code, without the sort of failure its owner declares with it.
  **The product does the same** for every owner's own code (`schedule.not_found` in `tests/assistant-cross-entry.test.ts`). Whether a call was refused or
  may be tried later was not said. **Fixed here**: the declared sort follows the code (`schedule.not_found: not_found`), never the diagnostic.
- **`unclassified` is the work record's word, and the model never sees it.** The kernel's exit hands on the code alone, and only platform codes have a known sort, so
  a real plugin's own code is recorded as `unclassified` too. Not changed.
- **The evaluation room adds its own fault.** A recorded `failure_class: "forbidden"` is always raised as `unavailable`, and the class goes only into
  the diagnostic, which the model never gets. (Corrected after these trials, in #3769; a source read again after a refusal still told a different one until #3850.)
- **It did not drive the loops.** The refused source was called 2 times in the 99 steps of `1/daily-gap/on` and 3 times in the 74 of `2/daily-gap/on`.

## What changed

1. The capability directory gives each plugin the name (and summary) its author gave it, and each read its owner's description. Changes still list
   ids only. On the trials' own capabilities it grows from 25,468 to 53,916 characters, still one page. That is less than one page of
   `find-capabilities`, and it covers every read.
2. `find-capabilities` takes an exact `provider_id`, so one lookup gives the schema. It matches ids only: no words, no ranking, no limit.
3. A range of a round's material larger than one answer may carry is now a smaller page with the right `next`. Until now the SDK cut the middle out
   while `next` pointed past it. With every built-in plugin on, the new directory takes two pages.
4. A refusal carries its declared sort.

5. In a run whose own compaction line is at 120,000 tokens or more (the Assistant's is 40% of the window), older lookups stay until that compaction,
   which goes by their size. Smaller runs keep the SDK's rule. This needed a per-run setting in the SDK
   ([Prologue #274](https://github.com/molis-ai/molis-prologue/pull/274)). It holds for every Agent, Coding included.

## Live comparison

Eight shipped questions that need a source, three times each on main and with all five changes, `deepseek-flash` answering and judging, a window
of 1,000,000 tokens ([every trial](assistant-source-finding-2026-12-22-deepseek-flash.json)). The person ran it: all of before first, then all of after.

| | Before | After |
| --- | ---: | ---: |
| Read, or tried to read, one of the question's own sources | 20 of 24 | 24 of 24 |
| Rounds that ran into the turn limit | 1 | 0 |
| Model requests | 557 | 370 |
| Exactly the same read made again | 139 | 54 |
| `find-capabilities`, failed calls included | 133 | 60 |
| Refused or failed calls | 146 | 85 |
| Input tokens (of these, from the cache) | 26.4 million (49%) | 15.2 million (64%) |
| Passed | 11 of 24 | 13 of 24, and 1 the judge could not decide |

- **It finds its sources with a third fewer requests and about 40% fewer tokens.** The two causes were changed together, so their shares are not known.
- **The answers did not get measurably better.** The difference in passes is within chance. Most remaining failures use last week's or another
  project's figures, or leave the draft unsaved: the right source was read and the wrong one used beside it.
- 24 trials a side are few, and four against none for "source not reached" is itself not beyond chance (p = 0.11, two-sided).
- Coding was not tried with a live model.

## Not changed

- **The model's own habits**: asking again for what is in front of it, and not stopping when it has the answer.
- **The room shows a question's title as the project's name** (`room.ts`, `display_name` and `projectTitle`), and many titles in the four sets
  on main state the expected answer: 「没发出去就说没发出去」, 「现金流看不到时如实说」, 「改负责人只改这一件」. Earlier passes of such questions
  are weaker evidence. Correcting it, and the failure class above, changes the conditions of shipped questions and needs new versions. It is a
  task of its own, so that the same questions could be compared before and after this change. (Done after these trials, in #3769.)
