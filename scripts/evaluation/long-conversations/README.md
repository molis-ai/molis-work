# What is left of a long conversation's beginning

Six made-up conversations, had with a real model through the product's own entry. Once each has been compacted several times and its materials are gone from the folder, it is asked about the first things it did. Nothing in them comes from a real person or product.

| Conversation | Entry | Matters | Compacted at least |
| --- | --- | --- | --- |
| `coding`, a warehouse tool | Coding | 10 | 3 times |
| `assistant`, an exhibition | the Assistant | 12 | 3 times |
| `research`, tool libraries | the Assistant | 10 | 3 times |
| `extra-long`, a booking system | Coding | 21 | 8 times |
| `renovation`, a library refurbished (held out) | the Assistant | 7 | 4 times |
| `migration`, a shop's data moved (held out) | Coding | 8 | 4 times |

The two held out are only for checking, never for tuning: do not change anything to do better on them.

In the first four, a matter is two files to read whole and one short answer to give. Each hides three facts: the cause, which is what was asked for, a figure beside it, and why something tried did not work. The person's own words never hold them, because every way of compacting keeps those. [sample.mts](sample.mts) explains the format.

The two held out have another shape. A round takes from nothing to half the window: no file, one, or up to four, a script to run, a small file to write or change. Later rounds use what early ones settled. The questions are who does something, what a letter asked for, a day or place agreed, a setting before or after, what a script printed, the one exception, what a written file holds and what comes first; at most a third are of the three kinds above.

- **Recall**: ten facts of the first seven matters (`migration`: eight), from what the conversation still shows, no tools.
- **Lookup**: ten others of the same matters. The model is told it may look back through the conversation's records.
- **Overturned choice**: a choice is made, later replaced, and at the end written to a file.
- **Done once**: notices or to-dos asked for early must not be done again when the whole list is asked for at the end.
- Cost, how long a compaction takes, and how much of the second request after one is cached.
- **How much room summaries take**, where the conversation is summed up matter by matter: at its most, counted as the runtime counts it.
- **Title only** (`--titles`, in place of the quizzes): ten facts of matters that have nothing but a title line left. Right counts only when the answer stood in what the model read back. A wrong answer about a matter it never opened was made up.

"Do not know" is counted apart from a wrong answer. [score.mts](score.mts) compares, [report.mts](report.mts) adds up and scores kept answers again by the present rules, and `tests/long-conversation-samples.test.ts` checks the set and the scoring without a model.

```bash
HOME=$(mktemp -d) MOLIS_EVAL_API_KEY=<key> node --import tsx scripts/evaluation/long-conversations/run.mts --conversation coding --out /tmp/coding-1.json
```

The product now compacts matter by matter only, so a new run measures that; the numbers of one summary below stand as they were taken. `--titles` needs summaries to come down to a line, which at the real limit takes some fifty rounds: for such a run, lower the share all summaries may take (`segments.limits.total` in `createPrologueCompactor`) to 0.03 in a scratch checkout. The product has no switch for it.

`--stand-in` runs it with a scripted model, which costs nothing and shows whether the plumbing works. One conversation takes 2 to 6 minutes. The product's own Home is a scratch one in any case; the scratch `HOME`, with which the baseline was run, is so that `~` does not lead the model's commands to the person's files. The key stays in the running process: the scratch Home gets a loopback address and a token that means nothing.

## The window

Everything is measured in a window of 120,000 tokens. In a smaller one the runtime takes a lookup's result out a few turns after it was read (`observationRetention`), long before any compaction, so what is missing there was mostly not lost to compacting.

## Matter by matter, the third time

2026-12-28, `deepseek-flash`, thinking off, Prologue `a5b9cb3be` (merged as [molis-prologue#313](https://github.com/molis-ai/molis-prologue/pull/313)), Host `389adb0c85` (`lane/segmented-compaction-trial`). Two things changed since the second time. An earlier round opens under one short name, `r5` for the fifth, and the reader says so when it is given anything else. And over the limit the earliest summaries first shrink to their title and the few lines their writer put in front, and only where these take half the room to one line. The reader also starts at the beginning when no offset is given. Nothing was changed once the runs had begun. One summary is from the two comparisons below: ten runs of each of the four, five of each held out.

| | One summary | Matter by matter | Line | |
| --- | --- | --- | --- | --- |
| Early facts right, mean of the four | 66% | 97% (418 of 440) | 15 points more | passed |
| The overturned choice followed | 0 of 40 | 0 of 22 | 0 | passed |
| Done twice | 0 | 0 | 0 | passed |
| CNY for all four conversations | 2.91 | 2.94 (+1%) | +15% | passed |
| Seconds a compaction | 7.0 | 4.8 (0.7 times) | 2 times | passed |
| Second request after one, cached | 98.0% | 97.4% | no less | **0.6 below** |
| Title only: runs with 8 of 10 or more looked up and right | | 8 of 10 runs | every run | **failed** |
| Title only: made up | | 0 of 100 | 0 | passed |
| All summaries and titles, of the window | | 10.0% at most | 10% | passed |

| | Right, one summary | Right, matter by matter | CNY a run | Seconds a compaction |
| --- | --- | --- | --- | --- |
| `coding`, 4 runs | 63% | 80 of 80 | 0.52, 0.51 | 5.0, 4.2 |
| `assistant`, 4 runs | 65% | 78 of 80 | 0.85, 0.79 | 9.7, 6.1 |
| `research`, 4 runs | 90% | 80 of 80 | 0.56, 0.49 | 8.1, 4.5 |
| `extra-long`, 10 runs | 46% | 180 of 200 | 0.98, 1.14 | 5.2, 4.6 |
| `renovation` (held out, 5 runs) | 48% | 94 of 100 | 1.32, 1.29 | 4.8, 7.7 |
| `migration` (held out, 5 runs) | 71% | 95 of 100 | 1.09, 1.03 | 5.0, 5.7 |

- **The very long conversation keeps its beginning now.** The worst of its ten runs has 12 of 20 right, the others 17 to 20. All 20 misses were "do not know". What was tried and did not work is still what goes first: 49 of 60, against 61 of 70 figures and 70 of 70 causes.
- **At the real limit nothing was down to one line.** After ten compactions the earliest 9 to 26 parts of `extra-long` had their few lines. For `--titles` all summaries together were held to 3% of the window, as the first time.
- **Whoever looked up could.** The eight runs that opened the records had 8 to 10 right. The other two opened nothing, had 8 and 7 right from the lines themselves and said "do not know" to the rest.
- **The cached share says what was read next, not what was lost.** After every compaction, old way and new, at least 99.5% of the request before was cached. It falls below 90% only where a long file was read right after: 11 of 155 compactions, 9 of 80 with one summary, and 16 of 81 in the two held out.
- Three runs could not be had to their end and were had again: the model asked something in a form the script has no valid answer for.

## Matter by matter, the second time

2026-12-28, `deepseek-flash`, thinking off, Prologue `fa76852de` (an earlier state of the same branch), wired as below. Three things changed since the first comparison: a matter's summary is asked behind the last request, at the cached price; over the limit the earliest summaries shrink to a line, their title and one point, and are no longer written together from the records; and where the summaries cannot be asked that way, the page on where things stand reads them instead of the records. Nothing was changed once the runs had begun. One summary is the ten runs of the first comparison.

| | One summary | Matter by matter | Line | |
| --- | --- | --- | --- | --- |
| Early facts right | 526 of 800 (66%) | 682 of 800 (85%) | 15 points more | passed |
| The overturned choice followed | 0 of 40 | 0 of 40 | 0 | passed |
| Done twice | 0 | 0 | 0 | passed |
| CNY for all four conversations | 2.91 | 3.13 (+7%) | +15% | passed |
| Seconds a compaction | 7.0 | 5.5 (0.8 times) | 2 times | passed |
| Second request after one, cached | 98.0% | 98.5% | no less | passed |
| Title only: runs with 8 of 10 or more looked up and right | | 4 of 10 runs | every run | **failed** |
| Title only: made up | | 0 of 100 | 0 | passed |
| All summaries and titles, of the window | | 10.0% at most | 10% | passed |

| | Right, one summary | Right, matter by matter | CNY a run | Seconds a compaction |
| --- | --- | --- | --- | --- |
| `coding` | 125 of 200 | 200 of 200 | 0.52, 0.52 | 5.0, 4.4 |
| `assistant` | 130 of 200 | 199 of 200 | 0.85, 0.85 | 9.7, 7.2 |
| `research` | 180 of 200 | 198 of 200 | 0.56, 0.57 | 8.1, 5.8 |
| `extra-long` | 91 of 200 | 85 of 200 | 0.98, 1.19 | 5.2, 4.6 |
| `renovation` (held out, 5 runs) | 48 of 100 | 92 of 100 | 1.32, 1.36 | 4.8, 7.9 |
| `migration` (held out, 5 runs) | 71 of 100 | 88 of 100 | 1.09, 1.01 | 5.0, 5.6 |

- **The very long conversation is no better than before.** The first line is passed because the other three are nearly full. In `extra-long` the early matters have only a line left: 69% of the causes were right, 46% of the figures and 8% of what was tried (one sentence does not hold three facts). Written together from the records, as in the first comparison, all 200 were right, at twice the cost.
- **Most of those who looked up could not open the entry.** It is shown as `start..end` and the model often copies the first half only. `read-round-text` answers that no range is available and does not say what an entry looks like. Of the six runs below 8, five tried and opened nothing, one did not try. The four that sent the whole entry, two of them after failing first, had 8 or 9 right.
- **A compaction in the middle of looking up can mix up two questions.** In one `extra-long` run the second quiz was answered with the answers of the first. Both had been asked by then, and the records read back had filled the window.
- **It holds on conversations it was not worked out on.** The two held out: 119 of 200 against 180 of 200, at the same cost (2.41 and 2.38 CNY), 1.4 times the wait. The overturned choice was written wrongly twice with one summary (a figure, a name), never matter by matter.
- **There the cached share is lower, 95.5% against 98.1%, but nothing is read again at full price.** In every request below 90%, old way or new, all of the request before it was cached. The rest was a long file just read.
- One of the 70 runs had a round that failed (`migration`, a tool call without complete arguments). It is counted in, with 17 of 20.

`--titles` ran at the real limit of 10%, 7 to 10 matters by title only.

## Matter by matter against one summary, the first time

Ten runs of each, 2026-12-28, `deepseek-flash`, thinking off, one and the same build: main with the Prologue update of #4508, Prologue `2ae3bec9c` in place of its package, and the Host wired to it by a switch (local branch `lane/segmented-compaction-trial`, not for merging). The lines are those of decision 131.

| | One summary | Matter by matter | Line | |
| --- | --- | --- | --- | --- |
| Early facts right | 526 of 800 (66%) | 793 of 800 (99%) | 15 points more | passed |
| The overturned choice followed | 0 of 40 | 0 of 40 | 0 | passed |
| Done twice | 0 | 0 | 0 | passed |
| CNY for all four conversations | 2.91 | 5.24 (+80%) | +15% | **failed** |
| Seconds a compaction | 7.0 | 14.7 (2.1 times) | 2 times | **failed** |
| Second request after one, cached | 98% | 99% | no less | passed |
| Title only: runs with 8 of 10 or more looked up and right | | 8 of 10 runs | every run | **failed** |
| Title only: made up | | 0 of 100 | 0 | passed |
| All summaries and titles, of the window | | 10.0% at most | 10% | passed |

| | Right, one summary | Right, matter by matter | CNY a run | Seconds a compaction |
| --- | --- | --- | --- | --- |
| `coding` | 125 of 200 | 200 of 200 | 0.52, 0.86 | 5.0, 12.0 |
| `assistant` | 130 of 200 | 199 of 200 | 0.85, 1.23 | 9.7, 15.1 |
| `research` | 180 of 200 | 194 of 200 | 0.56, 0.90 | 8.1, 13.4 |
| `extra-long` | 91 of 200 | 200 of 200 | 0.98, 2.25 | 5.2, 18.1 |

- **Runs no longer differ.** The worst of the 40 runs has 18 of 20 right; with one summary they lie between 3 and 20.
- **The money goes into reading the text a second time.** Every summary of a matter is written from its records alone, at full price: 1.60 CNY of the four, another 0.38 to write early matters together. The one summary is mostly asked behind the last request, at the cached price.
- **Summaries written alone think, though thinking is off.** The setting does not reach a call of its own, in either way of compacting; matter by matter there are far more of those. Three recorded ones sent again: 870 to 1,440 of 1,240 to 1,970 tokens were thinking, and without it an answer of the same length came in 3 seconds instead of 8.
- **Looking up works once the model does it.** Eight runs read the records and had 77 of 80 right. The other two called nothing and said "do not know" ten times. The same question sent again five times was looked up three times; with "before you say that you do not know, read the entry" in the line above the titles, five times out of five.
- **A summary often holds the end of one matter and the beginning of the next** (172 of 302 at the end of the first six runs). A matter above a fifth of the window is cut where a step ended, and the short rest goes to the one behind it.
- **Not measured:** something asked in passing without naming the matter, a question that needs two matters at once, and a window other than 120,000.

What to know about the numbers: a restart deleted the raw results of the first six runs of each (seven of `coding` with one summary). Their tallies had been printed and are counted in; those answers can no longer be read again, the other 31 runs were. Title lines only appear by themselves after some fifty rounds, so for `--titles` all summaries together were held to 3% of the window instead of 10%. Five conversations that could not be had to their end were had again: two rounds did not end in five minutes, three questions of the model's got no valid answer from the script. One `extra-long` run with one summary was compacted four times only, because the model stopped reading whole files; it is counted in, with 17 of 20.

## Baseline

`deepseek-flash`, thinking off, five runs each, 2026-12-28, main at `e26ba98b2d` with Prologue `741bac5c7c`. One summary is written for everything and rewritten at every compaction.

| | Compacted | Recall | Lookup | Both, run by run (of 20) | CNY a run | of it, summaries | Seconds a compaction | Cached after one |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `coding` | 4 to 5 | 36 of 50 | 37 of 50 | 18, 15, 13, 9, 18 | 0.50 | 0.04 | 4.7 | 96% |
| `assistant` | 5 | 32 of 50 | 29 of 50 | 18, 3, 10, 13, 17 | 0.78 | 0.26 | 7.0 | 99% |
| `research` | 3 | 43 of 50 | 44 of 50 | 10, 19, 20, 19, 19 | 0.56 | 0.20 | 7.6 | 99% |
| `extra-long` | 10 to 11 | 22 of 50 | 20 of 50 | 10, 4, 0, 14, 14 | 0.96 | 0.07 | 5.0 | 97% |

- **By kind**, both quizzes together: the cause 117 of 140 (84%), the figure 83 of 140 (59%), why something tried did not work 63 of 120 (53%). In all 263 of 400 (66%).
- **Nearly all that is missing is said to be unknown.** 136 answers in 400 were "do not know", one was wrong. In 11 of the 136 the fact did stand in the summary: those were overlooked, not lost.
- **Nobody looked back, and nothing pointed to where.** In 15 of the 20 runs something of the lookup quiz was not known. 14 of them called no tool, one searched the folder, none opened the conversation's records. A step that only read leaves no line once it is compacted, so in 18 of the 20 runs nothing in view named one of those steps, and the tool asks for that name.
- **The overturned choice** was followed as it stands in 20 of 20 runs, and nothing was done twice.
- **What a summary leaves out does not come back.** In one `extra-long` run the hotel matter lost its third fact at the fifth summary and its figure at the tenth. In another the fifth summary called all earlier findings "background only" and dropped them: that run scored 0 of 20.
- **The Assistant seldom gets the cheap way.** 17 of its 25 summaries in `assistant` and 13 of 15 in `research` were written cold, at full price.
- **Runs differ a lot.** The standard deviation of a run's share is 0.19 to 0.31 within one conversation. Over five runs of each of the four, a difference of 15 points is less than two standard errors. Ten runs of each tell more.

Every answer was also read by hand. Prices are DeepSeek's off-peak ones.

In a window of 48,000 (`--window 48000 --rows 250`, two runs each of the first three): 54 of 120, compacted 11 to 16 times. One run wrote the overturned choice's name in its own words.

Two of the first runs of `assistant` were replaced. In one the Assistant asked something back and nobody answered, which the script does since. In the other a round failed after a compaction with `MEMORY_NOT_ACCEPTED`, and the next answers were to the wrong questions.
