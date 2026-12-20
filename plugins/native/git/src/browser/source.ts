import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { currentResult, placeOf, selectResult, type Place } from "./result-selection.js";
import { rememberOperation, reconcileEdits, forgetUnsentOperation } from "./draft-operations.js";
import { loadForm, rememberForm } from "./form-drafts.js";
import { changeId, readChangeId } from "../changes.js";
import { openConflict, paintResolve } from "./conflicts.js";
import { open, paintIndexAction } from "./diff.js";
import { paintBranches } from "./branches.js";
import { drawHistory, recordTitle, recordWords } from "./history.js";
import { home, markOpenRow, openPlace, openRowItem, paint, paintPicks, refresh, rowOf } from "./list.js";
import { openPullRequest, paintPullRequest } from "./pull-request.js";
import { active, begin, fit, inFolder, noteFailure, readHistory, request, reviewAsked, sayRefusal, showReviews, wasRefused, wide } from "./page.js";
import type { GitPage, Prepared } from "./page.js";
import type { OperationRecord, SummaryAnswer } from "./types.js";

const uiText = globalThis.t;

/** The newest operations read with the list: what the clean page and the history start from. */
const OPERATIONS_PAGE = 20;
const unsettled = (record: OperationRecord) => ["pending", "running", "unknown"].includes(record.outcome);

/**
 * Reads the folder's newest operations: settles the drafts they answer and says which one waits for the person. Answers the record of the
 * operation this page asked for, once it is settled. A notification is merely a hint to read.
 */
export async function loadOperations(page: GitPage, epoch: number): Promise<OperationRecord | null> {
  const workspace = page.workspace, prepared = page.lastPrepared, ticket = ++page.operationsTicket;
  const current = () => active(page, epoch) && page.workspace === workspace && page.lastPrepared === prepared && ticket === page.operationsTicket && !page.busy;
  try {
    const value = await readHistory(page, { page_size: page.resultSelection.kind === "history" ? Math.max(OPERATIONS_PAGE, page.records.length) : OPERATIONS_PAGE });
    if (!current() || value.workspace.workspace_id !== workspace) return null;
    // A draft's receipt can be older than the entire visible history. Look up just those outstanding operations.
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
    page.operationsCursor = value.next_cursor;
    const own = prepared ? records.find(record => record.review_id === prepared.reviewId) : undefined;
    const waits = prepared && (!own || unsettled(own)) ? { reviewId: prepared.reviewId, title: prepared.title, outcome: own?.outcome ?? "pending" } : null;
    const other = waits ? undefined : page.records.find(unsettled);
    page.waiting = waits ?? (other ? { reviewId: other.review_id, title: recordTitle(other), outcome: other.outcome } : null);
    drawHistory(page);
    if (!own || own.outcome === "pending" || own.outcome === "running") return null;
    if (own.outcome !== "unknown") page.lastPrepared = null;
    return own;
  } catch (error) {
    if (current() && !isAbort(error) && prepared) say(page, uiText.text("git.op.no-receipt", { op: prepared.title }));
    return null;
  }
}

/** Where the branch stands and what waits, read with every list. False when a later read has taken over. */
export async function loadSource(page: GitPage, epoch: number): Promise<boolean> {
  try {
    const value = await request<SummaryAnswer>(page, inFolder("/summary", page.workspace));
    if (!active(page, epoch)) return false;
    page.summary = value.summary;
    if (!value.summary) { molisWorkRequest.show(page.scStatus, value, uiText.text("git.error.status-unreadable"), { retry: () => void refresh(page) }); paintSource(page); return true; }
    page.draft = value.draft || "";
    if (!await loadForm(page, page.workspace, epoch)) return false;
    await loadOperations(page, epoch);
    if (!active(page, epoch)) return false;
    paintSource(page);
  } catch (error) {
    if (!active(page, epoch)) return false;
    molisWorkRequest.show(page.scStatus, error, uiText.text("git.error.status-unreadable"), { retry: () => void refresh(page) });
    paintSource(page);
  }
  return true;
}

/** How this branch stands against its remote, in one phrase, and which way it has to go. */
function standing(page: GitPage): { text: string; next?: "push" | "pull" } {
  const summary = page.summary;
  if (!summary) return { text: "" };
  if (summary.merging) return { text: summary.merging_from ? uiText.text("git.sync.merging", { branch: summary.merging_from }) : uiText.text("git.sync.merging-any") };
  if (!summary.remotes.length) return { text: uiText.text("git.sync.no-remote") };
  if (!summary.branch) return { text: "" };
  if (!summary.upstream) return { text: uiText.text("git.sync.not-pushed"), ...(summary.head_commit ? { next: "push" as const } : {}) };
  const { ahead, behind } = summary;
  if (behind) return { text: ahead ? uiText.text("git.sync.both", { ahead, behind }) : uiText.text("git.sync.behind", { count: behind }), next: "pull" };
  return ahead ? { text: uiText.text("git.sync.ahead", { count: ahead }), next: "push" } : { text: uiText.text("git.sync.even") };
}

/** Everything that follows from the summary and from what waits: the head, the foot and the buttons of the open item. */
export function paintSource(page: GitPage): void {
  const { summary } = page, held = page.busy || Boolean(page.waiting), because = page.waiting ? uiText.text("git.review.first") : "";
  const hold = (button: HTMLButtonElement) => { button.disabled = held; button.title = because; };
  page.q("[data-git-branch]").textContent = summary ? summary.branch || uiText.text("git.branch.detached", { commit: (summary.head_commit || "").slice(0, 8) }) : "";
  page.q<HTMLButtonElement>("[data-git-branch-toggle]").disabled = !summary || summary.merging;
  const { text, next } = standing(page), sync = page.q("[data-git-sync]");
  // While a merge is under way it is the one thing to know here.
  sync.textContent = summary?.merging ? text : [page.workspaceName, text].filter(Boolean).join(" · ");
  sync.title = summary?.upstream ?? page.workspaceName;
  const push = page.q<HTMLButtonElement>("[data-git-push]"), pull = page.q<HTMLButtonElement>("[data-git-pull]"), menuPull = page.q<HTMLButtonElement>("[data-git-menu-pull]");
  push.hidden = next !== "push";
  pull.hidden = next !== "pull";
  menuPull.hidden = !summary?.upstream || summary.merging;
  page.q("[data-git-pr-open]").hidden = !summary?.remotes.length || !summary.branch || summary.merging;
  for (const button of [push, pull, menuPull, ...page.host.root.querySelectorAll<HTMLButtonElement>("[data-git-merge-abort]")]) hold(button);
  paintFoot(page);
  paintPicks(page);
  paintIndexAction(page);
  paintBranches(page);
  paintPullRequest(page);
  paintResolve(page);
}

/** The foot shows one thing to do next: what waits for the person, the conflicts that stand in the way, or the commit. */
export function paintFoot(page: GitPage): void {
  const { summary, waiting, message } = page, kind = page.resultSelection.kind, elsewhere = waiting !== null && kind !== "review";
  const conflicts = summary?.conflicted.length ?? 0, staged = summary?.staged.length ?? 0, merging = Boolean(summary?.merging), written = Boolean(message.value.trim());
  page.q("[data-git-waiting]").hidden = !elsewhere;
  if (waiting) {
    page.q("[data-git-waiting-state]").textContent = waiting.outcome === "unknown" ? uiText.text("git.outcome.unknown") : waiting.outcome === "running" ? uiText.text("git.outcome.running") : uiText.text("git.outcome.pending");
    page.q("[data-git-waiting-what]").textContent = waiting.title;
  }
  page.q("[data-git-conflicts]").hidden = elsewhere || !conflicts;
  if (conflicts) page.q("[data-git-conflict-note]").textContent = uiText.text("git.conflict.merging", { count: conflicts });
  page.q("[data-git-composer]").hidden = elsewhere || conflicts > 0 || !summary;
  message.readOnly = waiting !== null;
  const ready = staged > 0 || merging, commit = page.q<HTMLButtonElement>("[data-git-commit]");
  commit.disabled = !ready || conflicts > 0 || waiting !== null || page.busy;
  // One primary at a time: while the open item has its own, the commit steps back.
  const leads = !commit.disabled && kind !== "pr" && kind !== "done" && kind !== "review";
  commit.classList.toggle("mw-btn--primary", leads);
  commit.classList.toggle("mw-btn--secondary", !leads);
  commit.querySelector("span")!.textContent = merging ? uiText.text("git.commit.merge") : staged ? uiText.text("git.commit.staged", { count: staged }) : uiText.text("git.op.commit");
  const draft = page.q<HTMLButtonElement>("[data-git-commit-draft]");
  draft.hidden = !ready || written || !page.draft || waiting !== null;
  page.q("[data-git-commit-state]").hidden = ready;
  page.q("[data-git-composer]").querySelector<HTMLElement>("[data-git-merge-abort]")!.hidden = !merging;
}

/** Said at the foot; `heard` keeps it for a screen reader when the page itself already shows what happened. */
function say(page: GitPage, text: string, heard = false): void {
  page.scStatus.textContent = text;
  page.scStatus.classList.toggle("mw-sr-only", heard);
}
/** A refusal that has no better place: the item it was asked from is no longer open. */
export function sayAtFoot(page: GitPage, error: unknown): void {
  page.scStatus.classList.remove("mw-sr-only");
  molisWorkRequest.show(page.scStatus, error, uiText.text("git.error.command-failed"));
}
function fail(page: GitPage, title: string, why: string): void {
  page.q("[data-git-failed]").hidden = !title;
  page.q("[data-git-failed-title]").textContent = title;
  page.q("[data-git-failed-why]").textContent = why;
}

/** The review the person was just asked for. Remembered before anything else can read the folder again. */
export function remember(page: GitPage, prepared: Prepared, workspace: string): boolean {
  if (page.workspace !== workspace || !page.lifetime.alive) return false;
  page.lastPrepared = prepared;
  page.waiting = { reviewId: prepared.reviewId, title: prepared.title, outcome: "pending" };
  say(page, uiText.text("git.op.review", { op: prepared.title }), true);
  return true;
}

/** Shows the Host's card for what waits. Only the Host draws it, and only a person decides it. */
export async function openReview(page: GitPage, source?: HTMLElement | null, back: Place = placeOf(page)): Promise<void> {
  const selection = selectResult(page, { kind: "review", back }, { source });
  page.q("[data-git-title]").textContent = page.waiting?.title ?? uiText.text("git.result.reviews");
  paintSource(page);
  paint(page);
  try {
    await showReviews(page);
    // The decision can have been made before the card was here.
    if (currentResult(page, selection) && page.lastPrepared) await refreshPrepared(page);
  } catch (error) {
    if (currentResult(page, selection)) noteFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.read-failed"), { retry: () => void openReview(page, source, back) }));
  }
}

/** Asks the Host to review one operation against the repository as shown, and opens the review. */
export async function prepare(page: GitPage, operation: { action: string } & Record<string, unknown>, title: string, source?: HTMLElement | null, revision = page.summary?.revision): Promise<void> {
  if (!page.summary || page.busy || page.waiting || !page.lifetime.visible) return;
  const workspace = page.workspace, operationId = crypto.randomUUID(), form = page.formDraft, signal = page.viewSignal, back = placeOf(page);
  let selection = page.resultSelection;
  const stillShowing = () => page.lifetime.alive && page.lifetime.visible && !signal?.aborted
    && page.viewSignal === signal && page.workspace === workspace && page.resultSelection === selection;
  const end = begin(page);
  page.busy = true;
  fail(page, "", "");
  say(page, "");
  paintSource(page);
  let dispatched = false, refused: { error: unknown } | null = null, shown = false;
  try {
    await rememberOperation(page, operationId, operation);
    dispatched = true;
    const answer = await postChunkedJson({ workspace_id: workspace, operation_id: operationId, revision, operation },
      body => request<{ review_id: string }>(page, "/operations", "POST", body));
    shown = remember(page, { operationId, action: operation.action, reviewId: answer.review_id, title, back }, workspace) && stillShowing();
  } catch (error) {
    const none = !dispatched || wasRefused(error), made = none ? null : await reviewAsked(page, operationId);
    if (made) shown = remember(page, { operationId, action: operation.action, reviewId: made.review_id, title, back }, workspace) && stillShowing();
    else {
      if (none) forgetUnsentOperation(page, form, operationId);
      refused = { error };
    }
  } finally {
    page.busy = false;
    paintSource(page);
    end();
  }
  if (shown) { await openReview(page, source, back); return; }
  if (!refused) return;
  if (!stillShowing()) { if (page.workspace === workspace && page.lifetime.alive && !isAbort(refused.error)) sayAtFoot(page, refused.error); return; }
  // The refusal can come from a repository that moved: read where it stands, then say it. A conflict is read again before it is sent again.
  await loadSource(page, page.generation);
  if (!stillShowing()) return;
  if (operation.action === "resolve" && typeof operation.path === "string") selection = await openConflict(page, operation.path, { quiet: true });
  if (!stillShowing()) return;
  const again = () => {
    if (!stillShowing()) return;
    if (operation.action === "resolve" && typeof operation.path === "string") void openConflict(page, operation.path);
    else void prepare(page, operation, title, source, revision);
  };
  const { error } = refused;
  if (selection.kind === "conflict" || selection.kind === "pr") noteFailure(page, target => sayRefusal(page, target, error, workspace, again));
  else { page.scStatus.classList.remove("mw-sr-only"); sayRefusal(page, page.scStatus, error, workspace, again); }
}

/** Only the recorded outcome of this page's operation can release its pending review. */
export async function refreshPrepared(page: GitPage): Promise<void> {
  const prepared = page.lastPrepared, epoch = page.generation;
  if (!prepared) return refresh(page);
  const end = begin(page);
  try {
    const record = await loadOperations(page, epoch);
    if (!active(page, epoch) || page.busy) return;
    if (!record) { paintFoot(page); return; }
    const here = page.resultSelection.kind === "review";
    if (record.outcome === "succeeded") page.landed = new Set(prepared.rows?.map(otherSide));
    await refresh(page, () => arrive(page, prepared, record, here));
  } finally { end(); }
}

const otherSide = (key: string): string => {
  const row = readChangeId(key);
  return row ? changeId(row.path, row.side === "index" ? "worktree" : "index") : key;
};

/** A review of this workspace was decided: say how it ended, read the repository again, and go on from there. */
export async function afterDecision(page: GitPage, workspaceId: string): Promise<void> {
  if (page.busy || !page.lifetime.visible || !workspaceId || workspaceId !== page.workspace) return;
  if (page.lastPrepared) return refreshPrepared(page);
  // One that was asked for elsewhere (an assistant, another window) was decided here.
  const selection = page.resultSelection;
  await refresh(page, selection.kind === "review" ? () => { if (page.waiting) void openReview(page, undefined, selection.back); else openPlace(page, selection.back); } : undefined);
}

/** Where the person goes once their operation is settled. `here`: they are still looking at its review; anywhere else they are left alone. */
function arrive(page: GitPage, prepared: Prepared, record: OperationRecord, here: boolean): void {
  const { action, title, back } = prepared, words = recordWords(record);
  if (record.outcome === "unknown") { say(page, uiText.text("git.decision.uncertain", { op: title })); return; }
  if (record.outcome !== "succeeded") {
    if (record.outcome === "failed") fail(page, uiText.text("git.op.failed", { op: title }), words);
    else say(page, uiText.text("git.op.rejected", { op: title }), true);
    if (here) openPlace(page, back);
    return;
  }
  const finishes = ["commit", "push", "pr-create"].includes(action), shows = finishes || action === "stage" || action === "unstage" || action === "resolve";
  // The page shows the rest itself: the conflicts a merge stopped on are listed, and counted at the foot.
  const seen = shows || Boolean(page.summary?.conflicted.length);
  say(page, shows ? uiText.text("git.op.done", { op: title }) : words, seen);
  if (!here) return;
  if (finishes) { finish(page, action, words); return; }
  if (action === "stage" || action === "unstage" || action === "resolve") {
    const moved = prepared.rows?.map(otherSide).map(key => rowOf(page, key)).find(row => row !== undefined);
    const left = page.changeRows.some(row => row.kind === (action === "resolve" ? "conflicts" : "changes"));
    if (!wide(page) || action !== "unstage" && left) home(page);
    else if (moved) openRowItem(page, moved, true);
    else if (back.kind === "conflict") void open(page, back.path.split("/"), "index", { quiet: true });
    else home(page);
    if (action !== "unstage" && !left) writeMessage(page);
    return;
  }
  home(page);
}

/** Everything to commit is staged: the next thing is the message. A merge starts from words the person can change. */
function writeMessage(page: GitPage): void {
  if (page.summary?.merging && !page.message.value.trim() && page.draft) useDraft(page);
  if (wide(page) && !page.message.value.trim()) page.message.focus({ preventScroll: true });
}
function useDraft(page: GitPage): void {
  page.message.value = page.draft;
  rememberForm(page);
  fit(page.message);
  paintFoot(page);
}

/** A commit, a push or a pull request is done: what came of it, and the step that usually follows. */
function finish(page: GitPage, action: string, words: string): void {
  selectResult(page, { kind: "done" });
  const { summary } = page, next = page.q("[data-git-done-next]"), what = page.q("[data-git-done-what]");
  page.q("[data-git-done-title]").textContent = action === "commit" ? uiText.text("git.done.commit") : action === "push" ? uiText.text("git.done.push") : uiText.text("git.done.pr");
  what.replaceChildren(...linked(page, words));
  const step = (label: string, primary: boolean, run: (button: HTMLElement) => void) => {
    const button = document.createElement("button");
    button.type = "button"; button.className = `mw-btn mw-btn--${primary ? "primary" : "secondary"}`; button.textContent = label;
    page.lifetime.listen(button, "click", () => run(button));
    return button;
  };
  const steps: HTMLElement[] = [], main = summary?.branch === "main" || summary?.branch === "master";
  if (action === "commit" && standing(page).next === "push") steps.push(step(uiText.text("git.op.push"), true, button => void push(page, button)));
  if (action === "push" && summary?.branch && !main && summary.branches.length > 1) steps.push(step(uiText.text("git.pr.open"), true, () => void openPullRequest(page)));
  steps.push(step(page.changeRows.length ? uiText.text("git.done.rest") : uiText.text("git.done.list"), false, () => home(page)));
  next.replaceChildren(...steps);
  markOpenRow(page);
  paintSource(page);
}

/** Git's own words with an address in them (the pull request that was opened) made a link. */
export function linked(page: GitPage, words: string): (string | HTMLElement)[] {
  return words.split(/(https:\/\/[^\s，。）)]+)/).map((part, index) => {
    if (index % 2 === 0) return part;
    const link = document.createElement("a");
    link.href = part; link.textContent = part; link.target = "_blank"; link.rel = "noopener noreferrer";
    page.lifetime.listen(link, "click", event => {
      if (!globalThis.molisWorkOpenExternalUrl) return;
      event.preventDefault();
      void globalThis.molisWorkOpenExternalUrl(part);
    });
    return link;
  });
}

export function push(page: GitPage, source: HTMLElement): Promise<void> {
  const summary = page.summary;
  const remote = summary?.upstream?.split("/")[0] || summary?.remotes.find((item) => item.name === "origin")?.name || summary?.remotes[0]?.name;
  return prepare(page, { action: "push", remote, set_upstream: !summary?.upstream }, uiText.text("git.op.push-branch", { branch: summary?.branch ?? "" }), source);
}

/** Commit, push, pull and giving up a merge: each is prepared for Host review and runs only if approved and the repository has not moved. */
export function installSource(page: GitPage): void {
  const { q, message, lifetime, host } = page;
  const asButton = (event: Event) => event.currentTarget as HTMLElement;
  const commit = (source: HTMLElement) => {
    if (!message.value.trim()) { say(page, uiText.text("git.commit.need-message")); message.focus(); return; }
    const staged = page.summary?.staged.length ?? 0;
    void prepare(page, { action: "commit", message: message.value }, page.summary?.merging ? uiText.text("git.commit.merge") : uiText.text("git.commit.staged", { count: staged }), source);
  };
  lifetime.listen(q("[data-git-commit]"), "click", event => commit(asButton(event)));
  lifetime.listen(message, "input", () => { fit(message); paintFoot(page); });
  lifetime.listen(message, "keydown", event => {
    const key = event as KeyboardEvent;
    if (key.key !== "Enter" || !(key.metaKey || key.ctrlKey) || key.isComposing) return;
    key.preventDefault();
    const button = q<HTMLButtonElement>("[data-git-commit]");
    if (!button.disabled) commit(button);
  });
  lifetime.listen(q("[data-git-commit-draft]"), "click", () => { useDraft(page); message.focus(); });
  lifetime.listen(q("[data-git-push]"), "click", event => void push(page, asButton(event)));
  for (const selector of ["[data-git-pull]", "[data-git-menu-pull]"]) lifetime.listen(q(selector), "click", event => void prepare(page, { action: "pull" }, uiText.text("git.op.pull"), asButton(event)));
  host.root.querySelectorAll<HTMLElement>("[data-git-merge-abort]").forEach(button => lifetime.listen(button, "click", () => void prepare(page, { action: "merge-abort" }, uiText.text("git.op.merge-abort"), button)));
  lifetime.listen(q("[data-git-waiting]"), "click", event => void openReview(page, asButton(event)));
  lifetime.listen(q("[data-git-failed-close]"), "click", () => fail(page, "", ""));
  // A choice in the menu closes it.
  const menu = host.root.querySelector<HTMLDetailsElement>(".git-more");
  if (menu) lifetime.listen(host.root, "click", event => { if (menu.open && !(event.target as Element).closest("summary")) menu.open = false; });
}
