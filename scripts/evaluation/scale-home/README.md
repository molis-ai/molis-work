# A large made-up Home

Fills an empty directory with a Home big enough to measure and walk through: [batch 57](../../../specs/post-anticorruption-roadmap/reference/batches/57.md) opens it instead of a copy of anybody's own data. The words are generated, the addresses are `example.com`, the model is a script on this machine. Nothing in it comes from a real person, and filling it costs nothing.

Build first (`pnpm build`), then:

```bash
node --import tsx scripts/evaluation/scale-home/seed.mts --out /tmp/scale-57 --size full
```

It took 9 minutes on a busy 10-core Mac and 24 on a busier day, most of them for the Coding rounds. Fill it once and copy it for each measurement (`cp -cR` takes no extra space on APFS).

`--size small` has the same shape in a few rows; it checks the script, not the product. `--today YYYY-MM-DD` fixes the day that due dates, calendar entries and messages lie around; left out, it is today. The same size and day give the same words, counts and project addresses. Ids of single to-dos, documents and conversations differ from run to run.

The directory gets `home/`, the two folders the Coding project works with, and `scale-home.json`. It has to be new or empty, and is refused when it is, holds or lies in the product's own Home. It is kept afterwards; delete it yourself. Secrets go to a file in the Home, never to the keychain.

## What goes in

[plan.mts](plan.mts) has the numbers. They were chosen for the batch and are not measured from anyone's Home.

| Space | Full size |
| --- | --- |
| Personal | 1,500 to-dos, 1,200 calendar entries and 40 repeating ones, 800 notes in Lingguang, 200 documents, 3,000 messages from 12 sources, 200 of them in the Inbox |
| 写代码 · 仓库工具 | 800 to-dos, 120 documents, one Coding conversation of 80 rounds and 12 of one, a repository of 400 files with an uncommitted rewrite of a 6,000-line file, a read-only folder of 100 files |
| 行业观察与写作 | 300 to-dos, 300 documents, 4,000 messages from 20 sources, 300 in the Inbox |
| Ten everyday projects | 100 to-dos, 40 documents, 40 calendar entries and 40 notes in Lingguang each |

One document in a hundred is a long one (120 sections). One Coding round in ten reads the large file and answers with 240 lines of code.

## How it gets there

- Coding rounds come first, through Coding's own route and the product's runtime on a real Host. Reading and writing files is real; the model's words are scripted. A round that skipped its file work fails the run.
- To-dos, calendar entries, notes and documents go through the plugins' own action handlers, called as the person, over the libraries of a Home no Host has open. The same checks run as when a page calls them. A running Host would answer each of these writes with work of its own (notices, organizing, indexes), which made thousands of them take far too long.
- Sources are registered by Feed's own service, and their messages go in by Feed's own ingest. The product fetches public addresses only, and these do not exist, so **this Home says nothing about how fast fetching is**. Every source is on manual: nothing goes to the network by itself.
- Then a Host opens the Home anew and counts to-dos, notes, documents and messages page by page, as a page reads them. A count that is off fails the run.
- `scale-home.json` keeps what was planned and what was counted. Calendar entries and the Inbox are planned only: they are not counted back.

It holds no Goals, no Assistant conversation, no finished briefs and no connected account. The scripted model is gone once the script ends, so a round started in this Home fails until another model is set.

## Opening it

Without signing in, as the first-screen report does:

```bash
MOLIS_WORK_HOME=/tmp/scale-57/home MOLIS_WORK_SECRET_BACKEND=file node scripts/visual/selected-home-server.mjs /tmp/scale-57/home 4391
```

Measure with nothing else running: `node scripts/machine-slot.mjs run browser --label "57 scale" -- <command>`.
