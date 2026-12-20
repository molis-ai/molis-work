import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { currentResult, placeOf, selectResult, type Place } from "./result-selection.js";
import { rememberOperation, reconcileEdits, forgetUnsentOperation } from "./draft-operations.js";
import { loadForm, rememberForm } from "./form-drafts.js";
import { changeId, readChangeId } from "../changes.js";
import { openConflict, paintResolve } from "./conflicts.js";
import { paintIndexAction } from "./diff.js";
import { paintBranches } from "./branches.js";
import { drawHistory, recordTitle, recordWords } from "./history.js";
import { followingOf, home, openNext, openPlace, openRowItem, paint, paintPicks, refresh, rowOf } from "./list.js";
import { openPullRequest, paintPullRequest } from "./pull-request.js";
import { active, begin, fit, inFolder, inItem, note, noteFailure, readHistory, request, reviewAsked, sayRefusal, showReviews, wasRefused } from "./page.js";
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
    if (current() && !isAbort(error) && prepared) tell(page, uiText.text("git.op.no-receipt", { op: prepared.title }));
    return null;
  }
}

/** Where the branch stands and what waits, read with every list. False when a later read has taken over. */
export async function loadSource(page: GitPage, epoch: number): Promise<boolean> {
  try {
    const value = await request<SummaryAnswer>(page, inFolder("/summary", page.workspace));
    if (!active(page, epoch)) return false;
    page.summary = value.summary;
    if (!value.summary) { sayFailure(page, target => molisWorkRequest.show(target, value, uiText.text("git.error.status-unreadable"), { retry: () => void refresh(page) })); paintSource(page); return true; }
    page.draft = value.draft || "";
    if (!await loadForm(page, page.workspace, epoch)) return false;
    await loadOperations(page, epoch);
    if (!active(page, epoch)) return false;
    paintSource(page);
  } catch (error) {
    if (!active(page, epoch)) return false;
    sayFailure(page, target => molisWorkRequest.show(target, error, uiText.text("git.error.status-unreadable"), { retry: () => void refresh(page) }));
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
  // The last commit offers the push right where the person is looking; the head does not say it twice.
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
  paintPullRequest(page);
  paintResolve(page);
}

/** The foot shows one thing to do next: what waits for the person, the conflicts that stand in the way, or the commit. */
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

/** Said at the foot of the list and, where an item is open instead, above it. `heard` is for what the page already shows: only a screen reader is told. */
export function tell(page: GitPage, text: string, heard = false): void {
  page.heard.textContent = heard ? text : "";
  page.scStatus.textContent = heard ? "" : text;
  if (text && !heard && inItem(page)) note(page, text);
}
/** The same for a read that failed, whose words and next step the platform draws. */
export function sayFailure(page: GitPage, fill: (target: HTMLElement) => void): void {
  page.heard.textContent = "";
  fill(page.scStatus);
  if (inItem(page)) noteFailure(page, fill);
}
/** An operation that did not happen: what it was, and why. It stays at the foot until the person closes it or asks for the next one. */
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
/** A refusal that has no better place: the person has gone on from where they asked. */
export function refusedElsewhere(page: GitPage, title: string, error: unknown): void {
  fail(page, uiText.text("git.op.failed", { op: title }), target => molisWorkRequest.show(target, error, uiText.text("git.error.command-failed")));
}
/** How the last operation went is read once the next one is asked for. */
export function clearOutcome(page: GitPage): void {
  tell(page, "");
  page.q("[data-git-failed]").hidden = true;
  page.q("[data-git-good]").hidden = true;
  page.nextStep = null;
}

/** The review the person was just asked for. Remembered before anything else can read the folder again. */
export function remember(page: GitPage, prepared: Prepared, workspace: string): boolean {
  if (page.workspace !== workspace || !page.lifetime.alive) return false;
  page.lastPrepared = prepared;
  page.waiting = { reviewId: prepared.reviewId, title: prepared.title, outcome: "pending" };
  tell(page, uiText.text("git.op.review", { op: prepared.title }), true);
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
  clearOutcome(page);
  paintSource(page);
  const following = operation.action === "resolve" ? followingOf(page, changeId(String(operation.path).split("/"), "worktree")) : undefined;
  const asked = (reviewId: string): Prepared => ({ operationId, action: operation.action, reviewId, title, back, ...(following ? { following } : {}) });
  let dispatched = false, refused: { error: unknown } | null = null, shown = false;
  try {
    await rememberOperation(page, operationId, operation);
    dispatched = true;
    const answer = await postChunkedJson({ workspace_id: workspace, operation_id: operationId, revision, operation },
      body => request<{ review_id: string }>(page, "/operations", "POST", body));
    shown = remember(page, asked(answer.review_id), workspace) && stillShowing();
  } catch (error) {
    const none = !dispatched || wasRefused(error), made = none ? null : await reviewAsked(page, operationId);
    if (made) shown = remember(page, asked(made.review_id), workspace) && stillShowing();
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
  if (!stillShowing()) { if (page.workspace === workspace && page.lifetime.alive && !isAbort(refused.error)) refusedElsewhere(page, title, refused.error); return; }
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
  else sayRefusal(page, page.scStatus, error, workspace, again);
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
  await refresh(page, selection.kind === "review" ? () => { if (page.waiting) void openReview(page, undefined, selection.back); else void openPlace(page, selection.back); } : undefined);
}

/** Where the person goes once their operation is settled. `here`: they are still looking at its review; anywhere else they are left alone. */
function arrive(page: GitPage, prepared: Prepared, record: OperationRecord, here: boolean): void {
  const { action, title, back } = prepared, words = recordWords(record), staging = action === "stage" || action === "unstage";
  if (record.outcome === "unknown") { tell(page, uiText.text("git.decision.uncertain", { op: title })); return; }
  if (record.outcome !== "succeeded") {
    // Said where they end up: the file or form it was asked from comes back first.
    void (here ? openPlace(page, back) : Promise.resolve()).then(() => {
      if (record.outcome === "failed") fail(page, uiText.text("git.op.failed", { op: title }), target => { target.textContent = words; });
      else tell(page, uiText.text("git.op.rejected", { op: title }), true);
      if (here && !inItem(page)) settleFocus(page);
    });
    return;
  }
  const finishes = action === "commit" || action === "push" || action === "pr-create";
  // The page shows the rest itself: what was staged stands in its new group, and the conflicts a merge stopped on are listed and counted.
  if (finishes) finish(page, action, words);
  if (here && (staging || action === "resolve")) goOn(page, prepared);
  else if (here) {
    // A merge or a pull that stopped goes on at the first conflict.
    const conflict = action === "merge" || action === "pull" ? page.changeRows.find(row => row.kind === "conflicts") : undefined;
    if (conflict) void openRowItem(page, conflict, { quiet: true }); else home(page);
  }
  const shown = finishes || staging || action === "resolve" || Boolean(page.summary?.conflicted.length);
  tell(page, shown ? uiText.text("git.op.done", { op: title }) : words, shown);
  if (here && !inItem(page)) settleFocus(page);
}

/** Asked from a file, the next one of its kind opens; with none left, or asked from the list, the list does. */
function goOn(page: GitPage, { action, rows, back, following }: Prepared): void {
  const moved = action === "unstage" && back.kind === "diff" ? rows?.map(otherSide).map(key => rowOf(page, key)).find(row => row !== undefined) : undefined;
  if (moved) { void openRowItem(page, moved, { quiet: true }); return; }
  if (action !== "unstage" && following && openNext(page, following)) return;
  home(page);
  const left = page.changeRows.some(row => row.kind === (action === "resolve" ? "conflicts" : "changes"));
  // Everything to commit is staged: the next thing is the message. A merge starts from words the person can change.
  if (action !== "unstage" && !left && page.summary?.merging && !page.message.value.trim() && page.draft) useDraft(page);
}

/** The keyboard goes on from the next thing to do, where what it was on has left the page. */
export function settleFocus(page: GitPage): void {
  const held = document.activeElement;
  if (!document.hasFocus() || held && held !== document.body && page.host.root.contains(held) && held.checkVisibility()) return;
  const next = ["[data-git-good-next] button", '[data-git-all="stage"]', "[data-git-commit-message]", "[data-git-branch-toggle]"].map(selector => page.host.root.querySelector<HTMLElement>(selector));
  next.find(target => target?.checkVisibility() && !(target as HTMLButtonElement).disabled)?.focus({ preventScroll: true });
}
function useDraft(page: GitPage): void {
  page.message.value = page.draft;
  rememberForm(page);
  fit(page.message);
  paintFoot(page);
}

/** A commit, a push or a pull request is done: what came of it stands at the foot of the list, with the step that usually follows. */
function finish(page: GitPage, action: "commit" | "push" | "pr-create", words: string): void {
  const { summary } = page, next = page.q("[data-git-good-next]"), main = summary?.branch === "main" || summary?.branch === "master";
  page.q("[data-git-good-title]").textContent = action === "commit" ? uiText.text("git.done.commit") : action === "push" ? uiText.text("git.done.push") : uiText.text("git.done.pr");
  page.q("[data-git-good-what]").replaceChildren(...linked(page, words));
  page.nextStep = action === "commit" && standing(page).next === "push" ? "push" : action === "push" && summary?.branch && !main && summary.branches.length > 1 ? "pr" : null;
  next.replaceChildren();
  if (page.nextStep) {
    const step = page.nextStep, button = document.createElement("button");
    button.type = "button"; button.className = "mw-btn mw-btn--secondary mw-btn--sm";
    button.textContent = step === "pr" ? uiText.text("git.pr.open") : summary?.upstream && summary.ahead ? uiText.text("git.op.push-count", { count: summary.ahead }) : uiText.text("git.op.push");
    page.lifetime.listen(button, "click", () => { if (step === "pr") { clearOutcome(page); void openPullRequest(page); } else void push(page, button); });
    next.append(button);
  }
  page.q("[data-git-good]").hidden = false;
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
    if (!message.value.trim()) { tell(page, uiText.text("git.commit.need-message")); message.focus(); return; }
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
  for (const selector of ["[data-git-failed-close]", "[data-git-good-close]"]) lifetime.listen(q(selector), "click", () => { clearOutcome(page); paintSource(page); message.focus({ preventScroll: true }); });
  // A choice in the menu closes it.
  const menu = host.root.querySelector<HTMLDetailsElement>(".git-more");
  if (menu) lifetime.listen(host.root, "click", event => { if (menu.open && !(event.target as Element).closest("summary")) menu.open = false; });
}
