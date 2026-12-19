# Roadmap panorama

The [home page](https://molis-ai.github.io/molis-work/#order) shows the near-term plan by delivery item. Work in progress carries an open PR that points to main. An item is listed under "紧接着做" (Next up) only when its unfinished hard prerequisites are all in progress and nothing else is being waited for. By default the whole item must merge first; a delivery whose original table clearly needs only some slices is checked as described below. Settling a design and the implementation are kept apart, and a delivery that can be partly done keeps its remaining conditions. PRs that are not linked to an item are listed separately below the near-term plan.

What follows is ordered by 57 personal work, 76 proactive assistance, 90 local acceptance, M1 release and server reading. It first takes the hard prerequisites of 57 and 76 and the partial deliveries named by the checkpoints, then orders by each item's own prerequisites. An item shared by several goals is listed only once, and grouping adds no serial condition. The number is the count of delivery rows in the group. Search covers the original number, the name, the slice number and the PR. Past deliveries can still be opened.

Open a delivery item to see what is upstream and downstream and to check the original text. An unfinished item can be expanded to copy "本项 Goal Prompt" (this item's Goal Prompt). The original batch prompt may cover several items; the single-item prompt limits the scope to the selected anchor and requires re-checking the current progress before work starts. The original [dependency graph](https://molis-ai.github.io/molis-work/#deps), [track table](https://molis-ai.github.io/molis-work/#tracks) and batch links are kept.

[Batch goals](batch-goals.json) states the problem each batch solves. The [short title table](delivery-titles.json) gives, by delivery anchor, the number, the title, the scope, and the acceptance and handoff requirements of this item (`verify`). The prompt keeps the full output, the prerequisites and where the original requirements went, from the evidence of merged and in-flight work. When delivery rows or the division of work change, review the goals and the acceptance together. A new item that is not configured keeps the title, the batch summary and the delivery original text of the original table.

[Owner actions](owner-actions.json) records, by batch number, the current status, the scope and the anchor to the original text. Only an item marked `pending` is shown as waiting for the owner. Approved and waived both apply only within the scope stated, and a waiver does not mean it was tested in practice. The original request at the start of a batch is kept folded; when it is not registered, check the original text. A status change needs a matching decision or a record by the person. The page grants no permission to execute.

[Work kinds](work-kinds.json) describes what a delivery contains. Whether it takes a track is decided first by the item-by-item record in the [track table](../../specs/post-anticorruption-roadmap/reference/tracks.md). For example, 56-3 changes action input types and the compile check, which is implementation, and the track table still says it takes no track. The topics of the unified work partition are grouped by the batch numbers 106 to 111, and changing a title does not change the reading directory.

The upstream `aliases` registers only the slices that clearly belong to this row. When a slice later becomes its own row, the independent number takes precedence. The downstream `requires` lists only the slices that the original table names explicitly. For example, 127-3 waits for 127-2a and 127-2c. When both slices are listed in the `parts` array of the same 127-2 row, and the PRs of that row are all verified as merged into main, 127-3 can follow. Waiting for the rest of the whole 127-2 still applies. An ordinary "partly merged" state, an open PR or a note cannot lift that condition. For details see the [close-out registry](../../specs/post-anticorruption-roadmap/reference/batch-runbook.md#delivery-status) and [dependency reading and review](DEPENDENCIES.md).

The desktop dependency graph keeps the layout of 9 December. Each stage is split into columns by the whole-batch prerequisites of the same stage, from left to right; cards in the same column go from top to bottom, and connected cards are kept close. Completed batches and batches that need no action go at the end of their column. Select a card to see what is upstream and downstream. On a phone the cards are laid out as a grid that fits the screen width, in the same order within a column. [The release of 9 December](https://github.com/molis-ai/molis-work/blob/e0b56011022f0699bbaf903de9d55a6f06ebb498/index.html)

The commit number in the page header points to the main version that generated the page. Expand a delivery item to see its start conditions and where its progress comes from. [Open the requirements panorama](https://molis-ai.github.io/molis-work/)

## Publishing

GitHub Actions run on any commit merged into main (`push`), and also when a PR that points to main is opened, closed, set to Ready or has its receipt edited and the [Roadmap PR check](https://github.com/molis-ai/molis-work/actions/workflows/roadmap-pr-check.yml) finishes (notified through `workflow_run`, so the public repository's `pull_request_target` limit need not be relaxed). They read the latest roadmap from the trusted main branch, fetch the open PRs and the receipts of merged PRs after the cutoff (`receipt-cutoff.json`), and generate and test `index.html` and `status.json`. When something substantial changed, they update `gh-pages` and request a Pages build. A refresh every hour is the fallback. To retry, choose Run workflow on the main branch of [Roadmap panorama](https://github.com/molis-ai/molis-work/actions/workflows/roadmap-board-sync.yml). If generation fails, the last page that was published successfully is kept.

The historical baseline and the manual statuses (`暂停`, `无需处理`) stay in the [delivery status table](../../specs/post-anticorruption-roadmap/reference/delivery-status.json). Daily delivery PRs no longer edit that file by hand. Instead they fill in a structured `<!-- delivery ... -->` receipt at the end of the PR body; the PR gate (`pr_gate.py`) validates it and it is settled automatically after merge into main, and a later correction is simply `gh pr edit`. For a live local query run `pnpm roadmap:status [delivery number]` (or read `status.json` on `gh-pages`). Batch text is not a progress input. The [historical claim board](https://github.com/molis-ai/molis-work/issues/1743) is closed.

The explicit prerequisites in the batch files and the item-by-item table follow the source as it is updated. Expand a delivery item to see which external prerequisites are already in place, what is still awaited, and the matching evidence. [Item-by-item check of external prerequisites](../../specs/post-anticorruption-roadmap/reference/external-prerequisites.md) · [Dependency reading and review](./DEPENDENCIES.md)

## Local check

Run in the repository root at the target commit. The commands read GitHub data and put their output in a temporary folder.

```sh
out=$(mktemp -d)
python3 -IB tooling/roadmap-panorama/fetch_prs.py \
  --open "$out/open-prs.jsonl" \
  --merged-numbers "$out/merged-prs.jsonl" \
  --merged-receipts "$out/merged-receipts.jsonl"
sh tooling/roadmap-panorama/render.sh "$out/open-prs.jsonl" "$out/site" "$out/merged-prs.jsonl" "$out/merged-receipts.jsonl"
python3 -B -m unittest discover -s tooling/roadmap-panorama -p 'test_*.py'
PANORAMA_HTML="$out/site/index.html" PANORAMA_STATUS_JSON="$out/site/status.json" node --test tooling/roadmap-panorama/status.test.cjs
```
