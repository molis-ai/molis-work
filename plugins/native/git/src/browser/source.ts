import { paintResigning } from "./signing.js";
import { createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { changeId, LOCAL_PRESS, readChangeId } from "../changes.js";
import { openConflict, paintIndexAction, paintResolve } from "./diff.js";
import { forgetUnsentOperation, loadForm, reconcileEdits, rememberForm, rememberOperation } from "./form-drafts.js";
import { drawHistory, drawRecent, recordTitle, recordWords } from "./history.js";
import { followingOf, home, openNext, openPlace, openRowItem, paint, paintPicks, refresh, rowOf, settlePlace } from "./list.js";
import { active, begin, bindPopover, currentResult, inFolder, inItem, linked, noteFailure, placeOf, readHistory, request, reviewAsked, sayFailure, sayRefusal, selectResult, showReviews, tell, unsettledOutcome, wasRefused, type GitPage, type Place, type Prepared } from "./page.js";
import { hasPull } from "./pulls.js";
import type { OperationRecord, SummaryAnswer } from "./types.js";

const uiText = globalThis.t;

// --- Branches popover ---

export const branchesOf = (page: GitPage): string[] => (page.summary?.branches ?? []).filter(branch => !branch.startsWith("molis-work/writer/"));

function paintBranches(page: GitPage): void {
  const box = page.q("[data-git-branches]"), summary = page.summary;
  if (box.hidden || !summary) return;
  const typed = page.q<HTMLInputElement>("[data-git-branch-name]").value.trim(), all = branchesOf(page), held = page.busy || page.waiting ? ` disabled title="${uiText("git.review.first")}"` : "";
  const found = all.filter(branch => branch.toLowerCase().includes(typed.toLowerCase())).sort((a, b) => Number(b === summary.branch) - Number(a === summary.branch));
  const rows = found.map(branch => {
    const name = escapeHtml(branch), here = branch === summary.branch;
    return `<div class="git-b${here ? " is-cur" : ""}"><button type="button" data-git-branch-switch="${name}"${here ? " disabled" : held}><i>${here ? icon("check") : ""}</i><span translate="no">${name}</span></button>${
      here ? `<small>${uiText("git.branch.here")}</small>` : summary.branch ? `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-git-merge="${name}"${held}>${uiText("git.branch.merge")}</button>` : ""}</div>`;
  });
  if (typed && !all.includes(typed)) rows.push(`<div class="git-b is-new"><button type="button" data-git-branch-create${held}><i>${icon("plus")}</i><span>${uiText("git.branch.create", { name: typed })}</span></button>${
    summary.branch ? `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-git-branch-only${held}>${uiText("git.branch.create-only")}</button>` : ""}</div>`);
  page.q("[data-git-branch-list]").innerHTML = rows.join("");
}

export function installBranches(page: GitPage): void {
  const { lifetime } = page, box = page.q("[data-git-branches]"), button = page.q("[data-git-branch-toggle]"), field = page.q<HTMLInputElement>("[data-git-branch-name]");
  const popover = bindPopover(page, box, button, ".git-b > button:first-child:not(:disabled)", () => { field.value = ""; paintBranches(page); field.focus({ preventScroll: true }); });
  lifetime.listen(field, "input", () => paintBranches(page));
  lifetime.listen(box, "click", event => {
    const at = (selector: string) => (event.target as Element).closest<HTMLButtonElement>(selector), name = field.value.trim();
    const go = at("[data-git-branch-switch]"), merge = at("[data-git-merge]"), make = at("[data-git-branch-create]"), only = at("[data-git-branch-only]");
    if (!go && !merge && !make && !only) return;
    popover.toggle(false, false);
    if (go) { const to = go.dataset.gitBranchSwitch!; void prepare(page, { action: "branch-switch", name: to }, uiText.text("git.op.switch-to", { name: to }), button); }
    else if (merge) { const branch = merge.dataset.gitMerge!; void prepare(page, { action: "merge", branch }, uiText.text("git.op.merge-branch", { branch }), button); }
    else void prepare(page, { action: "branch-create", name, checkout: !only }, uiText.text("git.op.create-branch", { name }), button);
  });
}

// --- Source state, reviews & operations ---

const OPERATIONS_PAGE = 20;

async function loadOperations(page: GitPage, epoch: number): Promise<OperationRecord | null> {
  const workspace = page.workspace, prepared = page.lastPrepared, ticket = ++page.operationsTicket;
  const current = () => active(page, epoch) && page.workspace === workspace && page.lastPrepared === prepared && ticket === page.operationsTicket && !page.busy;
  try {
    const value = await readHistory(page, { page_size: page.resultSelection.kind === "history" ? Math.max(OPERATIONS_PAGE, page.records.length) : OPERATIONS_PAGE });
    if (!current() || value.workspace.workspace_id !== workspace) return null;
    const records = [...value.items];
    const outstanding = new Set(page.formDraft?.entry.value?.prepared.map(edit => edit.operation_id));
    if (prepared) outstanding.add(prepared.operationId);
    for (const record of records) outstanding.delete(record.operation_id);
    for (const operation_id of outstanding) {
      const receipt = await readHistory(page, { operation_id });
      if (!current() || receipt.workspace.workspace_id !== workspace) return null;
      records.push(...receipt.items);
    }
    await reconcileEdits(page, records);
    if (!current()) return null;
    page.records = [...value.items];
    page.recordsReady = true;
    page.operationsCursor = value.next_cursor;
    const own = prepared ? records.find(record => record.review_id === prepared.reviewId) : undefined;
    const waits = prepared && (!own || unsettledOutcome(own.outcome)) ? { reviewId: prepared.reviewId, title: prepared.title, outcome: own?.outcome ?? "pending" } : null;
    const other = waits ? undefined : page.records.find(record => unsettledOutcome(record.outcome));
    page.waiting = waits ?? (other ? { reviewId: other.review_id, title: recordTitle(other), outcome: other.outcome } : null);
    drawHistory(page);
    if (!own || own.outcome === "pending" || own.outcome === "running") return null;
    if (own.outcome !== "unknown") page.lastPrepared = null;
    return own;
  } catch (error) {
    if (current() && !isAbort(error)) {
      page.recordsReady = false;
      drawHistory(page);
      if (prepared) tell(page, uiText.text("git.op.no-receipt", { op: prepared.title }));
    }
    return null;
  }
}

export async function loadSource(page: GitPage, epoch: number): Promise<boolean> {
  try {
    const value = await request<SummaryAnswer>(page, inFolder("/summary", page.workspace));
    if (!active(page, epoch)) return false;
    page.summary = value.summary;
    if (!value.summary) { sayFailure(page, target => molisWorkRequest.show(target, value, uiText.text("git.error.status-unreadable"), { retry: () => void refresh(page) })); paintSource(page); return true; }
    page.draft = page.handedMessage || value.draft || "";
    if (!await loadForm(page, page.workspace, epoch)) return false;
    const prepared = page.lastPrepared, record = await loadOperations(page, epoch);
    if (!active(page, epoch)) return false;
    // How the operation ended may be found by any reading of the folder: it is said once that is done, whoever asked for it.
    if (prepared && record && record.outcome !== "unknown") page.afterRead = arrival(page, prepared, record);
    paintSource(page);
  } catch (error) {
    if (!active(page, epoch)) return false;
    sayFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.status-unreadable"), { retry: () => void refresh(page) }));
    paintSource(page);
  }
  return true;
}

function standing(page: GitPage): { text: string; next?: "push" | "pull" } {
  const summary = page.summary;
  if (!summary) return { text: "" };
  if (summary.merging) return { text: summary.merging_from ? uiText.text("git.sync.merging", { branch: summary.merging_from }) : uiText.text("git.sync.merging-any") };
  if (!summary.remotes.length) return { text: uiText.text("git.sync.no-remote") };
  if (!summary.branch) return { text: "" };
  if (summary.upstream_gone) return { text: uiText.text("git.sync.upstream-gone") };
  if (!summary.upstream) return { text: uiText.text("git.sync.not-pushed"), ...(summary.head_commit ? { next: "push" as const } : {}) };
  const { ahead, behind } = summary;
  if (behind) return { text: ahead ? uiText.text("git.sync.both", { ahead, behind }) : uiText.text("git.sync.behind", { count: behind }), next: "pull" };
  return ahead ? { text: uiText.text("git.sync.ahead", { count: ahead }), next: "push" } : { text: uiText.text("git.sync.even") };
}

function canUndo(page: GitPage, committed: NonNullable<OperationRecord["committed"]>): boolean {
  const { summary } = page;
  return summary?.head_commit === committed.id && summary.branch === committed.branch && !summary.merging
    && !summary.upstream_gone && (!summary.upstream || summary.ahead > 0);
}

export function paintSource(page: GitPage): void {
  if (page.committed && !canUndo(page, page.committed)) page.host.root.querySelector("[data-git-undo]")?.remove();
  const { summary } = page, held = page.busy || Boolean(page.waiting), because = page.waiting ? uiText.text("git.review.first") : "";
  const hold = (button: HTMLButtonElement) => { button.disabled = held; button.title = because; };
  page.q("[data-git-branch]").textContent = summary ? summary.branch || uiText.text("git.branch.detached", { commit: (summary.head_commit || "").slice(0, 8) }) : "";
  page.q<HTMLButtonElement>("[data-git-branch-toggle]").disabled = !summary || summary.merging;
  const { text, next } = standing(page), sync = page.q("[data-git-sync]");
  sync.textContent = summary?.merging ? text : [page.workspaceName, text].filter(Boolean).join(" · ");
  sync.title = summary?.upstream ?? page.workspaceName;
  const push = page.q<HTMLButtonElement>("[data-git-push]"), pull = page.q<HTMLButtonElement>("[data-git-pull]"), menuPull = page.q<HTMLButtonElement>("[data-git-menu-pull]");
  push.hidden = next !== "push" || page.nextStep === "push";
  push.querySelector("span")!.textContent = summary?.upstream && summary.ahead ? uiText.text("git.op.push-count", { count: summary.ahead }) : uiText.text("git.op.push");
  pull.hidden = next !== "pull";
  menuPull.hidden = !summary?.upstream || summary.merging;
  page.q("[data-git-pr-open]").hidden = !summary?.remotes.length || !summary.branch || summary.merging;
  for (const button of [push, pull, menuPull, ...page.host.root.querySelectorAll<HTMLButtonElement>("[data-git-merge-abort]")]) hold(button);
  paintFoot(page);
  paintPicks(page);
  paintIndexAction(page);
  paintBranches(page);
  page.hooks.paintPullRequest();
  paintResolve(page);
  paintResigning(page);
}

export function paintFoot(page: GitPage): void {
  const { summary, waiting, message } = page;
  const conflicts = summary?.conflicted.length ?? 0, staged = summary?.staged.length ?? 0, merging = Boolean(summary?.merging), written = Boolean(message.value.trim());
  page.q("[data-git-waiting]").hidden = !waiting;
  if (waiting) {
    page.q("[data-git-waiting-state]").textContent = waiting.outcome === "unknown" ? uiText.text("git.outcome.unknown") : waiting.outcome === "running" ? uiText.text("git.outcome.running") : uiText.text("git.outcome.pending");
    page.q("[data-git-waiting-what]").textContent = waiting.title;
  }
  page.q("[data-git-conflicts]").hidden = Boolean(waiting) || !conflicts;
  if (conflicts) page.q("[data-git-conflict-note]").textContent = uiText.text("git.conflict.merging", { count: conflicts });
  page.q("[data-git-composer]").hidden = Boolean(waiting) || conflicts > 0 || !summary;
  message.readOnly = waiting !== null;
  const ready = staged > 0 || merging, commit = page.q<HTMLButtonElement>("[data-git-commit]");
  commit.disabled = !ready || conflicts > 0 || waiting !== null || page.busy;
  commit.classList.toggle("mw-btn--primary", !commit.disabled);
  commit.classList.toggle("mw-btn--secondary", commit.disabled);
  commit.querySelector("span")!.textContent = merging ? uiText.text("git.commit.merge") : staged ? uiText.text("git.commit.staged", { count: staged }) : uiText.text("git.op.commit");
  const draft = page.q<HTMLButtonElement>("[data-git-commit-draft]");
  draft.hidden = !ready || written || !page.draft || waiting !== null;
  page.q("[data-git-commit-state]").hidden = ready;
  page.q("[data-git-composer]").querySelector<HTMLElement>("[data-git-merge-abort]")!.hidden = !merging;
}

function fail(page: GitPage, title: string, why: (target: HTMLElement) => void): void {
  page.q("[data-git-failed]").hidden = false;
  page.q("[data-git-failed-title]").textContent = title;
  why(page.q("[data-git-failed-why]"));
  if (inItem(page)) noteFailure(page, target => {
    const name = document.createElement("strong"), said = document.createElement("span");
    name.textContent = title;
    why(said);
    target.replaceChildren(name, " ", said);
  });
}

export function refusedElsewhere(page: GitPage, title: string, error: unknown): void {
  fail(page, uiText.text("git.op.failed", { op: title }), target => molisWorkRequest.show(target, error, uiText.text("git.error.command-failed")));
}

export function clearOutcome(page: GitPage): void {
  tell(page, "");
  page.q("[data-git-failed]").hidden = true;
  page.q("[data-git-good]").hidden = true;
  page.nextStep = null;
}

export function remember(page: GitPage, prepared: Prepared, workspace: string): boolean {
  if (page.workspace !== workspace || !page.lifetime.alive) return false;
  page.lastPrepared = prepared;
  // What an earlier one still had to say is over: this one is on its way.
  page.afterRead = null;
  if (prepared.from) return true;
  page.waiting = { reviewId: prepared.reviewId, title: prepared.title, outcome: "pending" };
  tell(page, uiText.text("git.op.review", { op: prepared.title }), true);
  return true;
}

export async function openReview(page: GitPage, source?: HTMLElement | null, back: Place = placeOf(page)): Promise<void> {
  const selection = selectResult(page, { kind: "review", back }, { source });
  page.q("[data-git-signing-said]").replaceChildren();
  page.q("[data-git-title]").textContent = page.waiting?.title ?? uiText.text("git.result.reviews");
  paintSource(page);
  paint(page);
  try {
    await showReviews(page);
    if (currentResult(page, selection) && page.lastPrepared) await refreshPrepared(page);
  } catch (error) {
    if (currentResult(page, selection)) noteFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.read-failed"), { retry: () => void openReview(page, source, back) }));
  }
}

type Asked = [page: GitPage, operation: { action: string } & Record<string, unknown>, title: string, source?: HTMLElement | null, revision?: string, byPress?: boolean];
export async function prepare(...asked: Asked): Promise<void> { await ask(...asked); }
/** Answers what refused it, which is on the page by then. `byPress`: whether it is what the person just pressed for, and not something that follows from it. */
export async function ask(...[page, operation, title, source, revision = page.summary?.revision, byPress = true]: Asked): Promise<{ readonly error: unknown } | null> {
  if (!page.summary || page.busy || page.waiting || !page.lifetime.visible) return null;
  const workspace = page.workspace, operationId = crypto.randomUUID(), form = page.formDraft, signal = page.viewSignal, back = placeOf(page);
  // A first commit or a merge has no single parent to undo to. Remember this before the page refreshes.
  const undoMessage = operation.action === "commit" && page.summary.head_commit && !page.summary.merging && !page.summary.upstream_gone ? String(operation.message) : null;
  let selection = page.resultSelection;
  const stillShowing = () => page.lifetime.alive && page.lifetime.visible && !signal?.aborted
    && page.viewSignal === signal && page.workspace === workspace && page.resultSelection === selection;
  const end = begin(page);
  page.busy = true;
  clearOutcome(page);
  paintSource(page);
  const following = operation.action === "resolve" ? followingOf(page, changeId(String(operation.path).split("/"), "worktree")) : undefined;
  const asked = (reviewId: string, done = false): Prepared => ({ operationId, action: operation.action, reviewId, title, back, ...(following ? { following } : {}), ...(done ? { from: selection } : {}), ...(done && undoMessage ? { undoMessage } : {}) });
  let dispatched = false, refused: { error: unknown } | null = null, shown = false, pressed = false;
  try {
    await rememberOperation(page, operationId, operation);
    dispatched = true;
    const answer = await postChunkedJson({ workspace_id: workspace, operation_id: operationId, revision, operation },
      (body, final) => request<{ review_id: string; outcome?: string }>(page, "/operations", "POST", body, byPress && final && LOCAL_PRESS.has(operation.action)));
    pressed = answer.outcome !== undefined && answer.outcome !== "pending";
    shown = remember(page, asked(answer.review_id, pressed), workspace) && stillShowing();
    page.asked = { reviewId: answer.review_id, operation, title };
  } catch (error) {
    const none = !dispatched || wasRefused(error), made = none ? null : await reviewAsked(page, operationId);
    if (made) {
      pressed = made.outcome !== "pending";
      shown = remember(page, asked(made.review_id, pressed), workspace) && stillShowing();
      page.asked = { reviewId: made.review_id, operation, title };
    } else {
      if (none) forgetUnsentOperation(page, form, operationId);
      refused = { error };
    }
  } finally {
    page.busy = false;
    paintSource(page);
    end();
  }
  if (pressed) { await refreshPrepared(page); return null; }
  if (shown) await (page.inPlace ? page.inPlace.show() : openReview(page, source, back));
  if (shown || !refused) return null;
  if (page.inPlace) {
    page.inPlace.refused(refused.error);
    page.inPlace = null;
    if (stillShowing()) await loadSource(page, page.generation);
    return refused;
  }
  if (!stillShowing()) { if (page.workspace === workspace && page.lifetime.alive && !isAbort(refused.error)) refusedElsewhere(page, title, refused.error); return refused; }
  await loadSource(page, page.generation);
  if (!stillShowing()) return refused;
  if (operation.action === "resolve" && typeof operation.path === "string") selection = await openConflict(page, operation.path, { quiet: true });
  if (!stillShowing()) return refused;
  const again = () => {
    if (!stillShowing()) return;
    if (operation.action === "resolve" && typeof operation.path === "string") void openConflict(page, operation.path);
    else void prepare(page, operation, title, source, revision);
  };
  const { error } = refused;
  if (selection.kind === "conflict") noteFailure(page, target => sayRefusal(page, target, error, workspace, again));
  else sayRefusal(page, page.scStatus, error, workspace, again);
  return refused;
}

export async function refreshPrepared(page: GitPage, only?: "history"): Promise<void> {
  const prepared = page.lastPrepared, epoch = page.generation;
  if (!prepared && !only) return refresh(page);
  const end = begin(page);
  try {
    const record = await loadOperations(page, epoch);
    if (!active(page, epoch) || page.busy) return;
    if (!prepared || !record) {
      if (only) { drawRecent(page); paintSource(page); } else paintFoot(page);
      return;
    }
    await refresh(page, arrival(page, prepared, record));
  } finally { end(); }
}

/** What the page says and where it goes once the folder is read again after an operation. */
function arrival(page: GitPage, prepared: Prepared, record: OperationRecord): () => void {
  if (record.outcome === "succeeded") page.landed = new Set(prepared.rows?.map(otherSide));
  return () => {
    // Where the person is by then, or is on the way to: a file they picked while the folder was read stays theirs.
    const here = (prepared.from ? page.resultSelection === prepared.from : page.resultSelection.kind === "review") && !page.directoryItem, place = page.reopen;
    page.reopen = null;
    arrive(page, prepared, record, here);
    if (!here) { page.reopen = place; settlePlace(page); }
  };
}

const otherSide = (key: string): string => {
  const row = readChangeId(key);
  return row ? changeId(row.path, row.side === "index" ? "worktree" : "index") : key;
};

export async function afterDecision(page: GitPage, workspaceId: string): Promise<void> {
  if (page.busy || !page.lifetime.visible || !workspaceId || workspaceId !== page.workspace) return;
  if (page.lastPrepared) return refreshPrepared(page);
  const selection = page.resultSelection;
  // An operation that is just being read again says how it ended by itself.
  await refresh(page, page.afterRead ? undefined : selection.kind === "review" ? () => { if (page.directoryItem) settlePlace(page); else if (page.waiting) void openReview(page, undefined, selection.back); else void openPlace(page, selection.back); } : undefined);
}

function arrive(page: GitPage, prepared: Prepared, record: OperationRecord, here: boolean): void {
  const { action, title, back } = prepared, words = recordWords(record), staging = action === "stage" || action === "unstage";
  const { inPlace } = page;
  if (record.outcome === "unknown") { tell(page, uiText.text("git.decision.uncertain", { op: title }), inPlace !== null); void inPlace?.settled(words, record.outcome); return; }
  if (inPlace) {
    page.inPlace = null;
    tell(page, record.outcome === "succeeded" ? words : uiText.text(record.outcome === "failed" ? "git.op.failed" : record.outcome === "unconfirmed" ? "git.decision.unconfirmed" : "git.op.rejected", { op: title }), true);
    void inPlace.settled(record.outcome === "failed" ? words : "", record.outcome);
    return;
  }
  // Never known: the person looked at how things stand and went on, so nothing is said to have happened or not.
  if (record.outcome === "unconfirmed") {
    void (here ? openPlace(page, back) : Promise.resolve()).then(() => { tell(page, uiText.text("git.decision.unconfirmed", { op: title })); if (here && !inItem(page)) settleFocus(page); });
    return;
  }
  if (record.outcome !== "succeeded") {
    void (here ? openPlace(page, back) : Promise.resolve()).then(() => {
      if (record.outcome === "failed") fail(page, uiText.text("git.op.failed", { op: title }), target => { target.textContent = words; });
      else tell(page, uiText.text("git.op.rejected", { op: title }), true);
      if (here && !inItem(page)) settleFocus(page);
    });
    return;
  }
  const finishes = action === "commit" || action === "push";
  if (action === "commit") {
    page.committed = prepared.undoMessage && record.committed && canUndo(page, record.committed)
      ? { ...record.committed, message: prepared.undoMessage } : null;
  }
  if (finishes) finish(page, action, words);
  else if (action === "commit-undo") takenBack(page);
  if (here && (staging || action === "resolve")) goOn(page, prepared);
  else if (here) {
    const conflict = action === "merge" || action === "pull" ? page.changeRows.find(row => row.kind === "conflicts") : undefined;
    if (conflict) void openRowItem(page, conflict, { quiet: true }); else home(page);
  }
  const shown = finishes || staging || action === "resolve" || Boolean(page.summary?.conflicted.length);
  tell(page, shown ? uiText.text("git.op.done", { op: title }) : words, shown);
  if (prepared.leftOut) tell(page, prepared.leftOut);
  if (here && !inItem(page)) settleFocus(page);
}

function goOn(page: GitPage, { action, rows, back, following }: Prepared): void {
  const moved = action === "unstage" && back.kind === "diff" ? rows?.map(otherSide).map(key => rowOf(page, key)).find(row => row !== undefined) : undefined;
  if (moved) { void openRowItem(page, moved, { quiet: true }); return; }
  if (action !== "unstage" && following && openNext(page, following)) return;
  home(page);
  const left = page.changeRows.some(row => row.kind === (action === "resolve" ? "conflicts" : "changes"));
  if (action !== "unstage" && !left && page.summary?.merging && !page.message.value.trim() && page.draft) useDraft(page);
}

export function settleFocus(page: GitPage): void {
  const held = document.activeElement;
  if (!document.hasFocus() || held && held !== document.body && page.host.root.contains(held) && held.checkVisibility()) return;
  const next = ["[data-git-good-next] button", '[data-git-all="stage"]', "[data-git-commit-message]", "[data-git-branch-toggle]"].map(selector => page.host.root.querySelector<HTMLElement>(selector));
  next.find(target => target?.checkVisibility() && !(target as HTMLButtonElement).disabled)?.focus({ preventScroll: true });
}

export function useDraft(page: GitPage): void {
  page.message.value = page.draft;
  rememberForm(page);
  window.molisFit?.(page.message);
  paintFoot(page);
}

/** The last commit is taken back: what it held is staged again, and the words written for it are in the box unless others were written since. */
function takenBack(page: GitPage): void {
  const { committed, message } = page;
  page.committed = null;
  if (!committed || message.value.trim()) return;
  message.value = committed.message;
  rememberForm(page);
  window.molisFit?.(message);
  paintFoot(page);
}

export function finish(page: GitPage, action: "commit" | "push" | "pr", words: string): void {
  const { summary } = page, next = page.q("[data-git-good-next]");
  if (action === "commit") page.handedMessage = "";
  page.q("[data-git-good-title]").textContent = action === "commit" ? uiText.text("git.done.commit") : action === "push" ? uiText.text("git.done.push") : uiText.text("git.done.pr");
  page.q("[data-git-good-what]").replaceChildren(...linked(page, words));
  page.nextStep = action === "commit" && standing(page).next === "push" ? "push" : action === "push" && summary?.main_branch && summary.branch && summary.branch !== summary.main_branch && !hasPull(page) ? "pr" : null;
  next.replaceChildren();
  if (page.nextStep) {
    const step = page.nextStep, button = document.createElement("button");
    button.type = "button"; button.className = "mw-btn mw-btn--secondary mw-btn--sm";
    button.textContent = step === "pr" ? uiText.text("git.pr.open") : summary?.upstream && summary.ahead ? uiText.text("git.op.push-count", { count: summary.ahead }) : uiText.text("git.op.push");
    page.lifetime.listen(button, "click", () => { if (step === "pr") { clearOutcome(page); void page.hooks.openPullRequest(); } else void push(page, button); });
    next.append(button);
  }
  const { committed } = page;
  if (action === "commit" && committed) {
    const undo = document.createElement("button");
    undo.type = "button"; undo.className = "mw-btn mw-btn--ghost mw-btn--sm"; undo.textContent = uiText.text("git.op.commit-undo");
    undo.dataset.gitUndo = "";
    page.lifetime.listen(undo, "click", () => {
      if (page.committed === committed && canUndo(page, committed)) void prepare(page, { action: "commit-undo", commit: committed.id }, uiText.text("git.op.commit-undo"), undo);
    });
    next.append(undo);
  }
  page.q("[data-git-good]").hidden = false;
  paintSource(page);
}

function push(page: GitPage, source: HTMLElement): Promise<void> {
  const summary = page.summary;
  const remote = summary?.upstream?.split("/")[0] || summary?.remotes.find((item) => item.name === "origin")?.name || summary?.remotes[0]?.name;
  return prepare(page, { action: "push", remote, set_upstream: !summary?.upstream }, uiText.text("git.op.push-branch", { branch: summary?.branch ?? "" }), source);
}

export function installSource(page: GitPage): void {
  const { q, message, lifetime, host } = page;
  const asButton = (event: Event) => event.currentTarget as HTMLElement;
  const commit = (source: HTMLElement) => {
    if (!message.value.trim()) { tell(page, uiText.text("git.commit.need-message")); message.focus(); return; }
    const staged = page.summary?.staged.length ?? 0;
    void prepare(page, { action: "commit", message: message.value }, page.summary?.merging ? uiText.text("git.commit.merge") : uiText.text("git.commit.staged", { count: staged }), source);
  };
  const messageIme = createImeGuard();
  messageIme.bind(message, lifetime.signal);
  lifetime.listen(q("[data-git-commit]"), "click", event => commit(asButton(event)));
  lifetime.listen(message, "input", () => {
    if (page.handing?.folder === page.workspace) page.handing.typed = true;
    paintFoot(page);
  });
  lifetime.listen(message, "keydown", event => {
    const key = event as KeyboardEvent;
    if (key.key !== "Enter" || !(key.metaKey || key.ctrlKey) || messageIme.isActive(key)) return;
    key.preventDefault();
    const button = q<HTMLButtonElement>("[data-git-commit]");
    if (!button.disabled) commit(button);
  });
  lifetime.listen(q("[data-git-commit-draft]"), "click", () => { useDraft(page); message.focus(); });
  lifetime.listen(q("[data-git-push]"), "click", event => void push(page, asButton(event)));
  for (const selector of ["[data-git-pull]", "[data-git-menu-pull]"]) lifetime.listen(q(selector), "click", event => void prepare(page, { action: "pull" }, uiText.text("git.op.pull"), asButton(event)));
  host.root.querySelectorAll<HTMLElement>("[data-git-merge-abort]").forEach(button => lifetime.listen(button, "click", () => void prepare(page, { action: "merge-abort" }, uiText.text("git.op.merge-abort"), button)));
  lifetime.listen(q("[data-git-waiting]"), "click", event => void openReview(page, asButton(event)));
  for (const selector of ["[data-git-failed-close]", "[data-git-good-close]"]) lifetime.listen(q(selector), "click", () => { clearOutcome(page); paintSource(page); message.focus({ preventScroll: true }); });
  const menu = host.root.querySelector<HTMLDetailsElement>(".git-more");
  if (menu) lifetime.listen(host.root, "click", event => { if (menu.open && !(event.target as Element).closest("summary")) menu.open = false; });
}
