import type { CommitHandover } from "../action-definitions.js";
import { changeId } from "../changes.js";
import { home, moreChanges, paint, refresh, showFolder } from "./list.js";
import { begin, inItem, request, sayFailure, tell, type GitPage } from "./page.js";
import { leavePull } from "./pulls.js";
import { useDraft } from "./source.js";

const uiText = globalThis.t;

/** Another page, Coding for one, handed over the files of a round of work to be committed here: the list of that folder, with those files picked. */
export function openHandover(page: GitPage, folder: string, again: boolean): void {
  page.handedTo = folder;
  // The workbench says what its tab holds again at any press in the page: that closes nothing the person has just opened.
  if (again && page.folder === folder) return;
  expect(page, folder);
  // What it changed is newer than what this page may have read.
  if (page.folder === folder) void refresh(page); else showFolder(page, folder);
}

/**
 * More was handed over while this tab was already there: the workbench has nothing new to open, so the read says it (`handed`). True when
 * another folder is being read for it now.
 */
export function handedAgain(page: GitPage, waiting: readonly string[]): boolean {
  const hand = page.handing;
  if (hand?.phase === "failed" && hand.folder === page.workspace) {
    // A refresh after an interrupted receipt checks the same handover. Edits since it began still count.
    if (waiting.includes(hand.folder)) hand.phase = "ready";
    else page.handing = null;
    return false;
  }
  const folder = page.handedTo;
  if (folder === null || page.handing !== null || !waiting.includes(folder)) return false;
  expect(page, folder);
  if (page.workspace === folder) return false;
  showFolder(page, folder);
  return true;
}

/** Back to the list, where the files are picked once the folder is read. */
function expect(page: GitPage, folder: string): void {
  page.directoryItem = undefined; page.reopen = null;
  leavePull(page);
  if (inItem(page)) home(page);
  page.handing = { folder, phase: "ready", picked: false, typed: false };
}

/** Once the folder is read. What was handed over is given once, so what the person picks or writes after it stays theirs. */
export async function takeHandover(page: GitPage): Promise<void> {
  const hand = page.handing;
  if (!hand || hand.phase !== "ready" || page.workspace !== hand.folder || !page.view) return;
  hand.phase = "taking";
  const { folder } = hand, end = begin(page);
  const current = () => page.lifetime.alive && page.handing === hand && page.workspace === folder;
  try {
    const { handed } = await request<{ handed: CommitHandover | null }>(page, "/commits/taken", "POST", { workspace_id: folder });
    if (handed && current()) await fill(page, handed, hand);
  } catch (error) {
    if (!current()) return;
    hand.phase = "failed";
    sayFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.handed.unread"), { retry: () => {
      if (!current() || hand.phase !== "failed") return;
      hand.phase = "ready";
      void takeHandover(page);
    } }));
  } finally {
    if (page.handing === hand && hand.phase !== "failed") page.handing = null;
    end();
  }
}

async function fill(page: GitPage, { paths, message }: CommitHandover, hand: NonNullable<GitPage["handing"]>): Promise<void> {
  const { workspace } = page;
  const wanted = new Set(paths), of = (kind: "changes" | "staged") => new Set(page.changeRows.filter(row => row.kind === kind).map(row => row.path.join("/")).filter(path => wanted.has(path)));
  // A row that is not in the list cannot be picked: the pages it may be on are read first.
  for (let cursor = page.changesCursor, before = null as string | null; cursor !== null && cursor !== before && new Set([...of("changes"), ...of("staged")]).size < wanted.size; cursor = page.changesCursor) {
    before = cursor;
    await moreChanges(page);
    if (!page.lifetime.alive || page.workspace !== workspace || page.handing !== hand) return;
  }
  if (hand.picked) {
    tell(page, uiText.text("git.handed.selection-kept"));
    return;
  }
  const open = of("changes"), staged = [...of("staged")].filter(path => !open.has(path));
  page.picks.staged.clear(); page.picks.changes.clear();
  for (const path of open) page.picks.changes.add(changeId(path.split("/"), "worktree"));
  paint(page);
  if (!open.size && !staged.length) { tell(page, uiText.text("git.handed.none")); return; }
  const written = hand.typed || Boolean(page.message.value.trim());
  page.handedMessage = page.draft = message;
  if (!written && message && !page.waiting) useDraft(page);
  const count = open.size, total = wanted.size;
  tell(page, [
    !count ? uiText.text("git.handed.staged", { count: staged.length }) : count === total ? uiText.text("git.handed.picked", { count }) : uiText.text("git.handed.some", { count, total }),
    ...(written && message ? [uiText.text("git.handed.message-kept")] : []),
  ].join(" "));
}
