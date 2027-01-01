import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { listArg, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readStoredText, svgIcon, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { CODING_PLUGIN_ID } from "../../contract.js";
import type { CodingWorktree } from "../../git-actions.js";
import { el, sessionTitle, showFailure } from "../dom.js";
import { noteCreatedSession, refreshState, rememberConfiguration } from "./configuration.js";
import { api, roundActive, sessionPath, sessionSending, status, type ClickRule } from "./helpers.js";
import type { Page } from "./page.js";
import { readCurrent } from "./read.js";
import type { Overlap, RunView, SessionData, SessionRecord } from "./shapes.js";

/**
 * Another conversation branched off this one (115-5): it opens in the other half of the split with what was said so far, and this one goes on.
 * Which one a branch is of, and after which round, is the platform's to say (`forked_from`); this page only shows it on both sides.
 */
const besideKey = (page: Page, id: string) => `molis-coding-fork-beside:${page.root.dataset.codingPrefix}:${id}`;

/** There is something to branch off: a round that is over, or what this conversation itself was given. */
export const canFork = ({ s }: Page): boolean => Boolean(s.runtimeSessionId) && (s.allRuns.some(run => isTerminalAgentPhase(run.phase)) || Boolean(s.lastData?.forked_from?.rounds));

/** A passive conversation can be downloaded even on a device where it has no running session. */
export const canExport = (page: Page): boolean => canFork(page) || Boolean(page.s.lastData?.saved_history?.total);

/** Opened right beside what it is of, a branch says its earlier rounds in one line: they stand next to it. */
function openBeside(page: Page, session: SessionRecord): void {
  writeStoredText(besideKey(page, session.session_id), "1", "session");
  page.host.openBeside?.(CODING_PLUGIN_ID, session.session_id, sessionTitle(session));
}

/** Branches off after one round, or after the last one that is over. No file changes, and a round under way here goes on. */
export async function fork(page: Page, run_id?: string): Promise<void> {
  const { s } = page, id = s.current;
  if (!id || s.forking) return;
  s.forking = true;
  try {
    const { session } = await api<{ session: SessionRecord }>(page, sessionPath(id) + "/fork", "POST", run_id === undefined ? {} : { run_id });
    noteCreatedSession(page, session);
    s.state = { ...s.state, sessions: [session, ...s.state.sessions.filter(item => item.session_id !== session.session_id)] };
    drawForkLines(page);
    openBeside(page, session);
    await refreshState(page);
  } finally { s.forking = false; }
}

/** Under a round that is over: the conversations branched off after it, and the way to branch off another. */
export function forkLine(page: Page, block: HTMLElement, run: RunView): HTMLElement | null {
  const { s } = page, known = block.querySelector<HTMLElement>(":scope > [data-coding-fork-line]");
  if (!isTerminalAgentPhase(run.phase) || !s.current) { known?.remove(); return null; }
  const made = s.state.sessions.filter(item => item.forked_from?.session_id === s.current && item.forked_from.run_id === run.ref.run_id);
  const html = made.map(session => renderButton({ label: sessionTitle(session), icon: "git-branch", variant: "ghost", size: "sm", attrs: { "data-coding-fork-open": session.session_id, title: sessionTitle(session) } })).join("")
    + renderButton({ label: uiText.text(made.length ? "coding.fork.again" : "coding.fork.here"), ...(made.length ? {} : { icon: "git-branch" as const }), variant: "ghost", size: "sm", attrs: { "data-coding-fork-round": run.ref.run_id } });
  const line = known ?? Object.assign(el("div", "", "coding-fork-line"), { hidden: false });
  line.dataset.codingForkLine = "";
  if (line.dataset.drawn !== html) { line.dataset.drawn = html; line.innerHTML = html; }
  return line;
}

/** The project's conversations were read again: one may have been branched off here meanwhile, or have its name by now. */
export function drawForkLines(page: Page): void {
  const { s, turns } = page;
  for (const block of turns.querySelectorAll<HTMLElement>(":scope > [data-run]")) {
    const run = block.querySelector(":scope > [data-coding-fork-line]") && s.allRuns.find(one => one.ref.run_id === block.dataset.run);
    if (run) forkLine(page, block, run);
  }
}

/** Whether a branch's earlier rounds are folded: they are while it was just opened beside the conversation it is of. The person's own choice stands. */
export function foldsEarlier(page: Page, id: string): boolean {
  const { s } = page, chosen = s.forkFolds.get(id);
  if (chosen !== undefined) return chosen;
  const key = besideKey(page, id), beside = readStoredText(key, "session") !== null;
  if (beside) writeStoredText(key, null, "session");
  s.forkFolds.set(id, beside);
  return beside;
}

const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

/** Where a branch began, between the rounds it was given and its own: whose it is, and whether the two write to the same files. */
export function drawOrigin(page: Page, data: SessionData): void {
  const { s, turns } = page, { forked_from: from } = data;
  let place = turns.querySelector<HTMLElement>(":scope > [data-coding-fork-origin]");
  if (!from) { place?.remove(); return; }
  if (!place) { place = el("section", "", "coding-fork-origin"); place.dataset.codingForkOrigin = ""; }
  const after = turns.querySelector(":scope > [data-coding-saved-history]");
  if (place.parentElement !== turns || place.previousElementSibling !== after) { if (after) after.after(place); else turns.prepend(place); }
  const title = from.session && (sessionTitle(from.session) || uiText.text("coding.session.untitled")), busy = roundActive(page) || sessionSending(page), own = from.apart && s.worktree;
  const env = s.state.environment_readiness;
  // Git creates a folder from the project root, never from a worktree shared with the parent.
  const separable = !s.worktree && env?.workspace_id === s.workspaceId && env?.status !== "unavailable" && env?.separable === true;
  const key = JSON.stringify([title, from.session?.archived, from.rounds, from.apart, s.worktree?.canonical_path, busy, separable]);
  if (place.dataset.drawn === key) return;
  place.dataset.drawn = key;
  const heading = from.session && !from.session.archived ? Object.assign(el("button", uiText.text("coding.fork.from", { title: title! }), "coding-fork-origin__of"), { type: "button" }) : el("strong", title ? uiText.text("coding.fork.from", { title }) : uiText.text("coding.fork.from-gone"));
  if (heading instanceof HTMLButtonElement) heading.dataset.codingForkOf = from.session!.session_id;
  const note = el("p", own ? uiText.text("coding.fork.own-folder") : uiText.text(from.apart ? "coding.fork.apart" : "coding.fork.same-folder"));
  const action = document.createElement("template");
  // Once a round of its own is under way the folder is that round's; nothing is offered where there is nothing to be apart from.
  if (!busy && (own || !from.apart && separable)) action.innerHTML = renderButton(own ? { label: uiText.text("coding.fork.folder-back"), variant: "ghost", size: "sm", attrs: { "data-coding-fork-folder": "back" } }
    : { label: uiText.text("coding.fork.folder-own"), variant: "secondary", size: "sm", attrs: { "data-coding-fork-folder": "own" } });
  const said = el("div", "", "coding-fork-origin__said"), mark = el("span", "", "coding-fork-origin__mark");
  mark.innerHTML = svgIcon("git-branch");
  said.append(mark, heading, note, action.content);
  // A card asked for from here stands under it, whatever is said anew meanwhile.
  const reviews = place.querySelector<HTMLElement>(":scope > [data-coding-fork-review]");
  if (reviews) { place.firstElementChild!.replaceWith(said); return; }
  const under = Object.assign(el("div"), { hidden: true });
  under.dataset.codingForkReview = "";
  place.replaceChildren(said, under);
}

/**
 * A folder of this conversation's own, on a branch of its own from the last commit: Git prepares it, the person approves it on the platform's card
 * at `place`, and the next rounds work there. Null when it was not approved.
 */
export async function ownFolder(page: Page, place: HTMLElement): Promise<NonNullable<Page["s"]["worktree"]> | null> {
  const { host, lifetime, s } = page, id = s.current, parent = s.workspaceId, path = "/workspaces/" + encodeURIComponent(parent) + "/worktrees";
  if (!parent) throw new Error(uiText.text("coding.workspace.choose-first"));
  const { directory } = await api<{ directory: Pick<CodingWorktree, "worktree_id"> }>(page, path, "POST", { operation_id: crypto.randomUUID() });
  const over = new AbortController(), gone = lifetime.own(() => over.abort());
  place.hidden = false;
  try {
    const made = await new Promise<CodingWorktree | null>((resolve, reject) => {
      over.signal.addEventListener("abort", () => resolve(null), { once: true });
      // The folder's other cards may stand there too: what was approved is this one's once Git lists it.
      const decided = async (outcome: string) => {
        if (outcome === "rejected") { resolve(null); return; }
        const { worktrees } = await api<{ worktrees: CodingWorktree[] }>(page, path), one = worktrees.find(tree => tree.worktree_id === directory.worktree_id && !tree.problem);
        if (one) resolve(one);
      };
      void Promise.resolve(host.showReviews!(place, [], null, parent, { limit: 0 }, { lifetime, signal: over.signal, onDecision: outcome => void decided(outcome).catch(reject) })).catch(reject);
    });
    if (!made || s.current !== id || s.workspaceId !== parent) return null;
    await workIn(page, { worktree_id: made.worktree_id, canonical_path: made.canonical_path });
    return s.worktree;
  } finally {
    gone();
    over.abort();
    place.hidden = true;
    place.replaceChildren();
  }
}

/** The conversation's next rounds run in this folder of its own, or (null) in the project's folder again. */
async function workIn(page: Page, worktree: Page["s"]["worktree"]): Promise<void> {
  const { refs, s } = page, previous = s.worktree;
  s.worktree = worktree;
  rememberConfiguration(page);
  try { await refs.draft.flush(); }
  catch (error) { s.worktree = previous; rememberConfiguration(page); throw error; }
  await refreshState(page);
  await readCurrent(page);
}

async function changeFolder(page: Page, button: HTMLButtonElement): Promise<void> {
  const own = button.dataset.codingForkFolder === "own", place = page.q("[data-coding-fork-review]");
  button.disabled = true;
  try {
    if (!own) await workIn(page, null);
    else if (!await ownFolder(page, place)) status(page, uiText.text("coding.fork.folder-not-made"));
  } finally { button.disabled = false; }
}

/** What the person chose about work under way that names the same files. */
export type OverlapChoice = { readonly kind: "cancel" | "parallel" } | { readonly kind: "wait"; readonly target: Overlap } | { readonly kind: "folder"; readonly worktree_id: string };

/**
 * Other work under way names the same files. Asked over the box, where the words just sent stand: work in a folder of its own, wait, go ahead side by
 * side, or take the words back. `separable`: Git can make that folder now, which it cannot while this one holds changes no commit has.
 */
export function askOverlap(page: Page, overlaps: readonly Overlap[], separable: boolean): Promise<OverlapChoice> {
  const { lifetime, q, s } = page, box = q("[data-coding-overlap]"), first = overlaps[0]!;
  const many = overlaps.length > 1;
  const summary = ({ title, paths }: Overlap) => {
    if (many) return uiText.text("coding.overlap.title", { title, paths: listArg(paths) });
    const names = paths.slice(0, 3).map(folderName);
    return uiText.text("coding.overlap.title", { title, paths: paths.length > names.length ? uiText.text("coding.overlap.and-more", { paths: listArg(names), count: paths.length }) : listArg(names) });
  };
  return new Promise(resolve => {
    let open = true;
    const heading = el("h3", many ? uiText.text("coding.overlap.several") : summary(first));
    const doing = el("ul"), hint = el("p", uiText.text("coding.overlap.hint"));
    const actions = el("div", "", "coding-overlap__actions"), place = el("div");
    heading.id = "coding-overlap-title";
    for (const one of overlaps) {
      const row = el("li");
      if (many) row.append(el("strong", summary(one)));
      row.append(el("div", uiText.text(one.state === "running" ? "coding.overlap.running" : "coding.overlap.waiting", { task: one.task ?? "" })));
      doing.append(row);
    }
    const choose = (choice: OverlapChoice) => {
      if (!open) return;
      open = false;
      release();
      s.leaveOverlap = null;
      box.hidden = true;
      delete box.dataset.approving;
      box.replaceChildren();
      resolve(choice);
    };
    // Not approved, or not possible after all: the question stands, without that way out of it.
    const separate = async (button: HTMLButtonElement) => {
      actions.hidden = true;
      box.dataset.approving = "";
      hint.textContent = uiText.text("coding.fork.folder-from");
      try {
        const own = await ownFolder(page, place);
        if (own) { choose({ kind: "folder", worktree_id: own.worktree_id }); return; }
        hint.textContent = uiText.text("coding.overlap.hint");
      } catch (error) {
        button.remove();
        showFailure(hint, error);
      }
      actions.hidden = false;
      delete box.dataset.approving;
    };
    const release = lifetime.own(() => choose({ kind: "cancel" }));
    // The conversation is left with this open: nobody is here to answer it.
    s.leaveOverlap = () => choose({ kind: "cancel" });
    const offer = (label: string, value: OverlapChoice["kind"], variant: "primary" | "secondary" | "ghost") => {
      const holder = document.createElement("template");
      holder.innerHTML = renderButton({ label, variant, size: "sm", attrs: { "data-coding-overlap-choice": value } });
      const node = holder.content.firstElementChild as HTMLButtonElement;
      lifetime.listen(node, "click", () => { if (value === "folder") void separate(node); else if (value === "wait") choose({ kind: value, target: first }); else choose({ kind: value }); });
      actions.append(node);
    };
    // While the send is pending, only this question may start a folder review.
    if (s.lastData?.forked_from && s.lastData.session.session_id === s.current) drawOrigin(page, s.lastData);
    const apart = separable && !s.worktree;
    if (apart) offer(uiText.text("coding.fork.folder-own"), "folder", "primary");
    offer(many ? uiText.text("coding.overlap.wait-for", { title: first.title }) : uiText.text("coding.overlap.wait"), "wait", apart ? "secondary" : "primary");
    offer(uiText.text("coding.overlap.parallel"), "parallel", "secondary");
    offer(uiText.text("coding.overlap.cancel"), "cancel", "ghost");
    box.setAttribute("aria-labelledby", heading.id);
    place.hidden = true;
    box.replaceChildren(heading, doing, hint, place, actions);
    box.hidden = false;
  });
}

export const FORK_CLICKS: readonly ClickRule[] = [
  ["[data-coding-fork]", page => fork(page)],
  ["[data-coding-fork-round]", (page, target) => fork(page, target.dataset.codingForkRound)],
  ["[data-coding-fork-open]", (page, target) => { const session = page.s.state.sessions.find(item => item.session_id === target.dataset.codingForkOpen); if (session) openBeside(page, session); }],
  ["[data-coding-fork-of]", (page, target) => { const id = target.dataset.codingForkOf!, of = page.s.lastData?.forked_from?.session; page.host.openItem(CODING_PLUGIN_ID, id, sessionTitle(of)); }],
  ["[data-coding-fork-folder]", changeFolder],
  ["[data-coding-fork-fold]", (page, target) => {
    const section = target.closest<HTMLElement>("[data-coding-saved-history]")!, folded = !section.hasAttribute("data-folded");
    const { s, turns } = page;
    s.forkFolds.set(s.current, folded);
    // What opens goes on below the line that was pressed; the end is followed again where it is still in sight.
    s.follow.release();
    section.toggleAttribute("data-folded", folded);
    target.setAttribute("aria-expanded", String(!folded));
    if (turns.scrollHeight - turns.scrollTop - turns.clientHeight < 2) s.follow.resume();
  }],
];
