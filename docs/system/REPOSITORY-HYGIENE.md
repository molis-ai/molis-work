# Repository hygiene: what material stays in the tree

This file covers material that belongs to no package but keeps piling up in the repository: review screenshots and design records, miscellaneous files at the root, and the vendored Prologue packages. For each kind it says what stays, what does not, and who blocks it. It rests on the decisions of the repository anti-corruption cleanup (2026-10-08, the "评审截图与根目录材料" (review screenshots and root material) and "Prologue SDK 收敛与私有包" (Prologue SDK consolidation and private packages) entries in §1 of `specs/archive/repository-anti-corruption/spec.md`).

A deletion only ever removes files from the current tree; Git history is not rewritten. Deleted files are still visible in old commits, and each section below says where to get them.

## `.impeccable/`: review screenshots and design records

`.impeccable/` used to appear in two kinds of places: at the repository root and nested inside folders. Today **0 tracked `.impeccable/` files** remain in the repository — the former root `.impeccable/`, workbench, archived goal timeline, prototype sidecars, and the last nested sidecar (`horizontal/plugin-studio/.impeccable/design.json`, along with `specs/archive/plugin-builder/ui/design/approved-comp.png`) have all been removed to Git history (`a45ddf09fc`). Historically it held review screenshots (`review/`), design records (`surfaces/`, `design.json`) and mock images (`mocks/`).

**Keep only what is named.** A file stays in the tree if and only if a current spec, doc, Skill, test or script names it, or names the review group it belongs to:

- Named by path: `.impeccable/review/<group>/…`, `.impeccable/surfaces/<record>.md`. Markdown relative links (`../../.impeccable/…`) and brace forms (`preview-{desktop,mobile}.png`) both count. Naming a review group folder keeps the whole folder.
- Review groups written by tests: the folders that tests write through `REVIEW_EVIDENCE` or `reviewEvidenceUrl("<group>/")` in `tests/fixtures/review-evidence.ts`. Rerunning the tests with `MOLIS_WORK_REVIEW_EVIDENCE=1` refreshes these groups.
- Files named by a kept design record: the `.impeccable/…` paths written in the record, and the files in the same folder tree that its relative links point to, stay with the record.
- Sidecars named by role: when a design doc (`DESIGN.md`) mentions a "sidecar", it means the `.impeccable/design.json` in the same folder tree (exact values for shadows, motion and color scales), whether or not the sentence spells out the path. As long as a doc that mentions it exists, it stays.

`specs/archive/`, `docs/archive/` and the anti-corruption cleanup's own reports do not count as "current": a file named only by them does not stay.

**How to check who names a file**: check by path and by role. Checking by path alone misses wording like "kept in the sidecar" (the first cleanup round on 2026-10-08 missed two files this way; the recheck restored them).

```bash
# By path
git grep -n -F ".impeccable/review/<group>" -- . ':!specs/archive' ':!docs/archive'
# By role: which design docs rely on the design.json next to them
git grep -n -i "sidecar" -- '*DESIGN.md'
```

**New screenshots are not committed by default.** Test screenshots go to the ignored `.impeccable/qa/review/`. `MOLIS_WORK_REVIEW_EVIDENCE=1` only overwrites committed images of the same name; it adds no files.

**No longer machine-checked** (`113-2`, decision 70): the guardrail in `pnpm health:check` that counted committed `.impeccable/` files per review group and allowed the count only to go down (`scripts/gates/impeccable-files.mjs`) is retired. The rule still holds and review checks it: overwriting an image of the same name, renaming within a group and deleting files are all fine; adding an image, adding a review group or moving a file from one group to another needs a reason in the PR why it must be committed. Check "is it named" with the method above.

**Historical cleanups**:
- **2026-10-08 cleanup**: 1,104 files (1,085 at the root, 19 nested, about 112 MiB) were cut to 318 (about 21 MiB): 314 at the root (313 in `review/`, 1 in `surfaces/feed-source-workbench.md`) and 4 nested (`docs/design/archive/molis-work-onboarding/prototype/`, `oauth-redesign/`, `docs/design/archive/soft-workbench/`, and `horizontal/plugin-studio/`).
- **2026-11-21 (`91-0a`, decision 60 ⑤) & subsequent removals**: the 3 prototype sidecars, all remaining 314 root `.impeccable/` files, and on 2026-12-31 the final nested sidecar (`horizontal/plugin-studio/.impeccable/design.json`, plus `specs/archive/plugin-builder/ui/design/approved-comp.png`) were removed to Git history (`a45ddf09fc`). Today **0 tracked `.impeccable/` files** remain anywhere in the repository.
- Deleted in 2026-10-08: review groups nobody named, all of `mocks/`, `critique/`, `goalboard-surface-brief.md`, the root `design.json` (the root `DESIGN.md` does not rely on it), old workbench surface records (2), and 13 review images of the archived goal timeline design.

Every deleted file is in commit `e4bdeb12`:

```bash
git show e4bdeb12:.impeccable/mocks/decision/canon.png > /tmp/canon.png
git ls-tree -r --name-only e4bdeb12 -- .impeccable
```

## Root directory

The root holds only the repository's own entry files, package folders and configuration. The guardrail that counted entries missing from the list (`scripts/gates/root-entries.mjs`) and the list it read, `tooling/gates/root-allowlist.json`, were retired with `113-2`; review enforces the rule now. If a name really must be added at the root, the PR says why it cannot go anywhere else.

These used to be at the root and have moved:

| Material | Now | Notes |
| --- | --- | --- |
| `molis-work-introduction.html` (the fourth-edition introduction page of 9/25) | Removed from the current working tree (kept in Git history) | External introduction and operations docs all live in `docs/product-operations/` (consolidated 2026-10-18); for the old introduction page and the V0–V3 history archive, see `docs/product-operations/archive/版本说明.md` |
| `outputs/` (positioning material and business plan) | Not committed | `/outputs/` in `.gitignore`; business material lives outside the repository |
| `.zcode/` (session plans of a personal tool) | Not committed | `/.zcode/` in `.gitignore`; personal tool state stays out of the repository |

What was taken out of the tree for these two is only the committed files (three positioning and planning files under `outputs/molis-work-positioning-2026-09-25/`, one session plan under `.zcode/plans/`). Git history is not rewritten, so they are still in `e4bdeb12`, but that is the history of a public repository, not where business material belongs. **After the merge, when you pull in the main checkout, git also deletes these committed files from the working copy**: copy anything you want to keep outside the repository first. To retrieve and list them:

```bash
git ls-tree -r --name-only e4bdeb12 -- outputs .zcode
git show e4bdeb12:outputs/molis-work-positioning-2026-09-25/bp.zh-CN.md > bp.zh-CN.md
```

The two `.gitignore` lines for the old names `.goalboard/` and `.requirements/` were removed too: no code, doc or script creates these two folders in the repository now (the code has no reference to `.goalboard`; the `~/.goalboard` link in the Home folder belongs to the real Home, see `docs/system/HOME-DATA.md`).

## Raw captures and development machine paths

The two raw captures from product operations (`2026-10-17-快照.json`, 26,839 lines, and `2026-10-18-快照.json`, 14,525 lines, under `docs/product-operations/research/`) were committed in #717 (`59fd7850c`) and removed from the tree in #719 (`4e729b6c3`); since then `docs/product-operations/.gitignore` ignores `/research/*-快照.json` and `/research/raw/`. The two files held the local paths, branches and HEAD of the private repository molis-club, the paths and sha256 of 60 files, and the paths and git status of 38 worktrees; they held no tokens or email addresses.

User ruling, 2026-10-18: Git history is not rewritten (rewriting needs a force push), so the two files remain in the history of `59fd7850c`. From now on, rules block files of this kind: under `docs/` (including `archive/`), do not put raw captures (split a `.json` larger than 64 KiB or keep it outside the repository), and do not write absolute development machine paths that start with `/Users/` or `/home/` and contain a user name. The guardrail that enforced this (`scripts/gates/doc-raw-data.mjs` and `docsJsonBytes` in `tooling/gates/limits.json`) was retired with `113-2`; the rule is no longer machine-checked, and review checks it. The pre-push secret scan (`pnpm secrets:check`) still blocks tokens and keys. Raw captures live outside the repository. When a doc needs to point at a Home or worktree on some machine, write `~/.molis-work` or a repository-relative path, not an absolute path with a user name.

## Vendored Prologue packages

`vendor/prologue-sdk/` holds only the packages in use (AGENTS.md, Red Lines). Each vendored tgz has `<tgz>.sha256` and `<tgz>.provenance.json` beside it (byte count, SHA-256, integrity, upstream repository and full commit, the Node and pnpm used to build it). The upstream commit and rebuild steps of the current Prologue package are as stated in that folder's README and the `.provenance.json` next to the package (not repeated here, so this file does not go stale after a package swap). Historical patches keep no text: each patch's size, SHA-256, git blob, baseline, source and the packages it produced are recorded in `vendor/prologue-sdk/patch-history.json`. The patches themselves are all in commit `e4bdeb12` (and in the commits after it, up to the merge that deleted them), and can be retrieved by git blob.

The number of tgz files (one now, at most one more in flight) was once limited by `vendoredPrologueSdk` in `tooling/gates/limits.json`; since `113-2` it is no longer machine-checked, and review checks it. Whether the records match the files is still a guardrail: `scripts/gates/vendored-provenance.mjs` checks it in `pnpm health:check` (without a baseline). It fails when a tgz lacks `.sha256` or `.provenance.json`; when a record's byte count, SHA-256 or integrity does not match the tgz; when `source.commit` is not a full commit or `source.dirty` is not `false`; when a record remains after its package is replaced; when a patch named by `alsoBuildableFrom` is not in the folder or its byte count or SHA-256 does not match; when `patch-history.json` has the wrong format; or when a patch recorded as deleted is back in the folder.

- **Packages on in-flight branches follow the same rule**: first commit the Prologue change as a full commit, then pack from that commit. A package packed from an uncommitted worktree fails `source.dirty` (it cannot be rebuilt from the record). This guardrail added this requirement; it did not exist before.
- **Tests**: in `tests/vendor-provenance.test.ts` (run in CI), every check of the guardrail script has its own case: the case builds that one kind of violation in a small repository, and the guardrail fails. How to verify: in a copy of the script, change one thing at a time (remove each `problems.push`, flip each `&&`, `||`, `===`, `!==` to its opposite), then run this test file; every change must turn some case red. On 2026-10-08, 92 such changes were tried and none survived (an earlier version had 27 survivors, and cases were added for them). When you change the guardrail script, check again this way; do not just check that the new cases pass.
- **What the guardrail cannot read**: `patch-history.json` is checked for format only (whether fields exist, whether values are 40-character commits or 64-character SHA-256, whether lists have duplicates, whether every commit it references is listed in `upstream.commitsChecked`). It does not fetch `gitBlob` from Git to recompute byte counts and SHA-256, and does not check commits against upstream. These numbers were checked when they were written on 2026-10-08; to check them later, use the retrieval commands in the "已删除的历史补丁" (removed historical patches) section of `vendor/prologue-sdk/README.md` (`git cat-file blob <gitBlob>`, then `shasum -a 256`). `source.commit` in `provenance.json` is likewise checked only for shape, not for being a real upstream commit.

Per the decision, the tgz files of the two vendored packages (`prologue-sdk`, `search-evidence-layer`) will later come from a private registry or release attachments and will no longer sit in the public repository; until the registry is ready, they stay in `vendor/`.
