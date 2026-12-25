# How well Todo organizes materials

60 texts of the kinds people really hand over: 20 meeting minutes, 20 client mails, 20 retrospectives; Chinese, English and Japanese. They were written for this set, and nothing in them comes from a real person. What each should yield is marked by hand inside the text ([sample.mts](sample.mts) explains the marks) and taken out before a model sees it, so the expectation never comes from a model or from Todo's own code. In all: 60 things to do (7 of them already on the list), 42 waits, about 120 passages that must not become a to-do, and 6 texts with nothing to do.

- [score.mts](score.mts) compares an answer with the marks: what was missed, what was added wrongly, and among the found ones a wrong kind, date, person or match with an existing to-do. A suggestion is never preselected, so it counts neither way.
- [run.mts](run.mts) puts every text through `todo.organize.extract` with a real model, each in a project of its own in a scratch Home. The clock stands at the evening of 2026-12-22, so a result can be compared with an earlier one.
- `tests/todo-organize-samples.test.ts` checks the set and the scoring without a model.

```bash
MOLIS_EVAL_API_KEY=<key> pnpm exec tsx scripts/evaluation/todo-organize/run.mts --model deepseek-flash --base-url https://api.deepseek.com/anthropic --at-once 12 --json /tmp/todo-organize.json
```

## Baseline

`deepseek-flash`, method `basic`, one run, 2026-12-22. One run varies by a few points; repeat a surprising one before acting on it.

| | Found | Added wrongly | Precision |
| --- | --- | --- | --- |
| All | 96 of 102 (94%) | 8 | 92% |
| Minutes | 37 of 37 | 6 | 86% |
| Mails | 27 of 32 | 1 | 96% |
| Retrospectives | 32 of 33 | 1 | 97% |

What the first run showed, and the one change it led to: the prompt asked the model to "describe" what a date phrase means, so it often wrote a sentence where the app needs a structured date, and the whole answer could not be read. 58 of 102 were found then. The prompt now names the structured forms, and an entry with no date at all is accepted.

2026-12-24, after an answer stopped being thrown away whole for one ill-fitting detail (a number written as text, a reference used twice, an empty object for "nothing"):

| | Found | Added wrongly | Precision | Texts with no readable answer |
| --- | --- | --- | --- | --- |
| `deepseek-flash` | 96 of 102 (94%) | 6 | 94% | 1 (the model was not reached) |
| `MiniMax-M3` before | 43 of 102 (42%) | 11 | 80% | 28 |
| `MiniMax-M3` after | 68 of 102 (67%) | 12 | 85% | 11 |
| `MiniMax-M3` after, a date that cannot be read being told | 71 of 102 (70%) | 15 | 83% | 12 |

What is left is the model's own judgement and is not patched: it takes other people's work as something the person waits for (6 of the 8 added wrongly), leaves out a stated date it finds has already passed or could be read two ways (8), and passes over requests addressed to everyone or sent by a system (3 of the 6 missed; 2 more were one failed call).
