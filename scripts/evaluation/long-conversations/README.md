# What is left of a long conversation's beginning

Four made-up conversations, had with a real model through the product's own entry. Once each has been compacted several times and its materials are gone from the folder, it is asked about the first things it did. Nothing in them comes from a real person or product.

| Conversation | Entry | Matters | Compacted at least |
| --- | --- | --- | --- |
| `coding`, a warehouse tool | Coding | 10 | 3 times |
| `assistant`, an exhibition | the Assistant | 12 | 3 times |
| `research`, tool libraries | the Assistant | 10 | 3 times |
| `extra-long`, a booking system | Coding | 21 | 8 times |

A matter is two files to read whole and one short answer to give. Each hides three facts: the cause, which is what was asked for, a figure beside it, and why something tried did not work. The person's own words never hold them, because every way of compacting keeps those. [sample.mts](sample.mts) explains the format.

- **Recall**: ten facts of the first seven matters, from what the conversation still shows, no tools.
- **Lookup**: ten others of the same matters. The model is told it may look back through the conversation's records.
- **Overturned choice**: a choice is made, later replaced, and at the end written to a file.
- **Done once**: notices or to-dos asked for early must not be done again when the whole list is asked for at the end.
- Cost, how long a compaction takes, and how much of the second request after one is cached.

"Do not know" is counted apart from a wrong answer. [score.mts](score.mts) compares, [report.mts](report.mts) adds up and scores kept answers again by the present rules, and `tests/long-conversation-samples.test.ts` checks the set and the scoring without a model.

```bash
HOME=$(mktemp -d) MOLIS_EVAL_API_KEY=<key> node --import tsx scripts/evaluation/long-conversations/run.mts --conversation coding --out /tmp/coding-1.json
```

`--stand-in` runs it with a scripted model, which costs nothing and shows whether the plumbing works. One conversation takes 2 to 6 minutes. The product's own Home is a scratch one in any case; the scratch `HOME`, with which the baseline was run, is so that `~` does not lead the model's commands to the person's files. The key stays in the running process: the scratch Home gets a loopback address and a token that means nothing.

## The window

Everything is measured in a window of 120,000 tokens. In a smaller one the runtime takes a lookup's result out a few turns after it was read (`observationRetention`), long before any compaction, so what is missing there was mostly not lost to compacting.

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
