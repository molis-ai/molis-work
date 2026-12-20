import { isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { postChunkedJson } from "@molis-ai/molis-work-plugin-sdk/chunked-json";
import { readReviewNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { currentResult, selectResult } from "./result-selection.js";
import { rememberOperation, reconcileEdits, forgetUnsentOperation } from "./draft-operations.js";
import { loadForm, rememberForm, updateDraftButton } from "./form-drafts.js";
import { setOptions } from "./dom.js";
import { installConflicts, renderConflicts, openConflict } from "./conflicts.js";
import { refresh } from "./list.js";
import { active, inFolder, readHistory, request, sayRefusal, showReviews } from "./page.js";
import type { GitPage } from "./page.js";
import { outcomeLabel } from "./results.js";
import type { ResultRow, OperationRecord, PrSupportAnswer, SummaryAnswer, Translate } from "./types.js";

const uiText = globalThis.t;
const say = globalThis.say;

/** An operation by what it is called, here and in the record (whose tools carry a git- prefix); undefined for one the page does not know. */
export function operationLabel(_L: Translate, name: string): string | undefined {
  switch (name) {
    case "commit": return uiText.text("git.op.commit");
    case "branch-create": return uiText.text("git.op.branch-create");
    case "branch-switch": return uiText.text("git.op.branch-switch");
    case "push": return uiText.text("git.op.push");
    case "pr-create": return uiText.text("git.op.pr-create");
    case "merge": return uiText.text("git.op.merge");
    case "pull": return uiText.text("git.op.pull");
    case "resolve": return uiText.text("git.op.resolve");
    case "merge-abort": return uiText.text("git.op.merge-abort");
    default: return undefined;
  }
}

/** The text of an operation's record; an address in it (the PR that was opened) becomes a link. */
function recordItem(page: GitPage, op: OperationRecord): HTMLElement {
  const { readText } = page, item = document.createElement("li");
  item.dataset.outcome = op.outcome;
  // What it produced, why it failed or what it does, each drawn in the viewer's language: Git's words, or the platform's for a failure.
  const said = op.detail_text ? say.text(op.detail_text) : op.failure ? readReviewNotice(op.failure, text => say.text(text)) : op.summary_text ? say.text(op.summary_text) : "";
  const text = `${operationLabel(readText, String(op.tool).replace(/^git-/, "")) || op.tool} · ${outcomeLabel(readText, op.outcome)} · ${said}`;
  for (const [index, part] of text.split(/(https:\/\/[^\s，。）)]+)/).entries()) {
    if (index % 2 === 0) { item.append(part); continue; }
    const link = document.createElement("a");
    link.href = part; link.textContent = part; link.target = "_blank"; link.rel = "noopener noreferrer";
    page.lifetime.listen(link, "click", (event) => {
      if (!globalThis.molisWorkOpenExternalUrl) return;
      event.preventDefault();
      void globalThis.molisWorkOpenExternalUrl(part);
    });
    item.append(link);
  }
  return item;
}

/** The source-control block lists this many operations at a time, newest first. */
const OPERATIONS_PAGE = 6;

/**
 * Read the operation list (again from the newest, or `append` the next older page) and reconcile only the operation this page
 * prepared. A notification is merely a read hint.
 */
async function loadOperations(page: GitPage, append = false): Promise<boolean> {
  const { readText, scStatus, diffNotice } = page;
  const epoch = page.generation, workspace = page.workspace, prepared = page.lastPrepared;
  const more = page.s<HTMLButtonElement>("[data-git-operations-more]");
  if (page.busy || append && !page.operationsCursor) return false;
  const ticket = ++page.operationsTicket;
  const current = () => active(page, epoch) && page.workspace === workspace && page.lastPrepared === prepared && ticket === page.operationsTicket && !page.busy;
  const reason = uiText.text("git.decision.details");
  more.disabled = true;
  try {
    const value = await readHistory<OperationRecord>(page, "/operations",
      { page_size: append ? OPERATIONS_PAGE : Math.max(OPERATIONS_PAGE, page.operations.childElementCount), cursor: append ? page.operationsCursor : null });
    if (!current() || value.workspace.workspace_id !== workspace) return false;
    const rows = document.createDocumentFragment();
    for (const record of value.items) rows.append(recordItem(page, record));
    if (append) page.operations.append(rows);
    else page.operations.replaceChildren(rows);
    page.operationsCursor = value.next_cursor;
    more.hidden = value.next_cursor === null;
    if (append) return false;

    // A draft's receipt can be older than the entire visible history. Look up just those outstanding operations.
    const records = [...value.items];
    const outstanding = new Set(page.formDraft?.entry.value?.prepared.map(edit => edit.operation_id));
    if (prepared) outstanding.add(prepared.operationId);
    for (const record of records) outstanding.delete(record.operation_id);
    for (const operation_id of outstanding) {
      const receipt = await readHistory<OperationRecord>(page, "/operations", { operation_id });
      if (!current() || receipt.workspace.workspace_id !== workspace) return false;
      records.push(...receipt.items);
    }
    await reconcileEdits(page, records);
    if (!current() || !prepared) return false;
    const record = records.find(operation => operation.review_id === prepared.reviewId);
    if (!record || record.outcome === "pending" || record.outcome === "running") return false;
    const done = record.outcome === "succeeded", label = operationLabel(readText, prepared.action) || uiText.text("git.op.other");
    scStatus.textContent = record.outcome === "unknown" ? uiText.text("git.decision.uncertain", { reason }) : record.outcome === "denied" ? uiText.text("git.op.rejected", { op: label })
      : record.outcome === "failed" ? uiText.text("git.op.failed", { op: label, reason }) : done ? uiText.text("git.op.done", { op: label }) : `${label} · ${outcomeLabel(readText, record.outcome)}`;
    if (record.outcome !== "unknown") page.lastPrepared = null;
    if (page.resultSelection?.kind === "review" && page.resultSelection.operationId === prepared.operationId) diffNotice.textContent = scStatus.textContent;
    return true;
  } catch (error) {
    if (current() && append) molisWorkRequest.show(scStatus, error, uiText.text("git.error.read-failed"), { retry: () => void loadOperations(page, true) });
    else if (current() && prepared) scStatus.textContent = uiText.text("git.op.no-receipt", { reason });
    return false;
  } finally {
    if (current()) more.disabled = false;
  }
}

/** The block for branch, commit, push and PR: read from the repository's summary. */
export async function loadSource(page: GitPage): Promise<void> {
  const { sc, s, scStatus } = page, epoch = page.generation;
  try {
    const value = await request<SummaryAnswer>(page, inFolder("/summary", page.workspace));
    if (!active(page, epoch)) return;
    const summary = value.summary;
    page.summary = summary;
    page.scWorkspace = value.workspace.workspace_id;
    sc.hidden = true;
    if (!summary) { renderConflicts(page); molisWorkRequest.show(scStatus, value, uiText.text("git.error.status-unreadable"), { retry: () => void loadSource(page) }); return; }
    sc.hidden = false;
    if (!await loadForm(page, page.scWorkspace, epoch)) return;
    page.draft = value.draft || "";
    s("[data-git-branch]").textContent = summary.branch || uiText.text("git.branch.detached", { commit: (summary.head_commit || "").slice(0, 8) });
    const hasRemote = summary.remotes.length > 0;
    s("[data-git-sync]").textContent = !hasRemote ? uiText.text("git.sync.no-remote") : summary.upstream
      ? `↑${summary.ahead} ↓${summary.behind} · ${summary.upstream}` : uiText.text("git.pull.no-upstream");
    const staged = summary.staged.length, commit = s<HTMLButtonElement>("[data-git-commit]");
    commit.hidden = commit.disabled = !staged && !summary.merging;
    updateDraftButton(page);
    s("[data-git-commit-state]").hidden = !commit.hidden;
    if (!commit.hidden) commit.textContent = staged ? uiText.text("git.commit.staged", { count: staged }) : uiText.text("git.commit.merge");

    const push = s<HTMLButtonElement>("[data-git-push]"), pull = s<HTMLButtonElement>("[data-git-pull]");
    push.hidden = push.disabled = !summary.branch || !hasRemote || !summary.head_commit || Boolean(summary.upstream && !summary.ahead);
    if (!push.hidden) push.textContent = summary.upstream ? uiText.text("git.push.count", { count: summary.ahead }) : uiText.text("git.push.upstream");
    pull.hidden = pull.disabled = !summary.upstream || summary.merging;
    if (!pull.hidden) pull.textContent = summary.behind ? uiText.text("git.pull.count", { count: summary.behind }) : uiText.text("git.pull.any");

    const pr = s<HTMLButtonElement>("[data-git-pr-toggle]");
    pr.hidden = pr.disabled = !hasRemote;
    s("[data-git-sync-actions]").hidden = pr.hidden && pull.hidden;
    if (!hasRemote) {
      s("[data-git-pr-form]").hidden = true;
      s<HTMLButtonElement>("[data-git-pr-create]").disabled = true;
      pr.setAttribute("aria-expanded", "false");
    }

    // Branches Coding keeps for its independent writer directories are checked out there: they can be neither
    // switched to here nor a sensible PR target, so they are not offered.
    const others = summary.branches.filter((branch) => branch !== summary.branch && !branch.startsWith("molis-work/writer/"));
    const choice = s<HTMLSelectElement>("[data-git-branch-choice]"), mergeChoice = s<HTMLSelectElement>("[data-git-merge-choice]");
    setOptions(choice, others, choice.value);
    setOptions(mergeChoice, others, mergeChoice.value);
    renderConflicts(page);
    // The PR target follows the repository's main branch unless the person picked one; a value left over from the
    // branch previously checked out is not a choice.
    const base = s<HTMLSelectElement>("[data-git-pr-base]");
    setOptions(base, others, page.formDraft?.entry.value?.prBase && others.includes(page.formDraft.entry.value.prBase) ? page.formDraft.entry.value.prBase : ["main", "master"].find((branch) => others.includes(branch)));
    if (summary.conflicted.length) scStatus.textContent = uiText.text("git.conflict.count", { count: summary.conflicted.length });
    await loadOperations(page);
  } catch (error) { if (active(page, epoch)) { sc.hidden = !page.summary; molisWorkRequest.show(scStatus, error, uiText.text("git.error.status-unreadable"), { retry: () => void loadSource(page) }); } }
}

/** Asks the Host to review one operation against the repository as shown, and opens the review. */
export async function prepare(page: GitPage, operation: { action: string } & Record<string, unknown>, label: string, source: HTMLElement, revision = page.summary?.revision): Promise<void> {
  const { scStatus, diffNotice, q } = page;
  if (!page.summary || page.busy || !page.lifetime.visible) return;
  const workspace = page.scWorkspace, operationId = crypto.randomUUID(), form = page.formDraft;
  let selection = page.resultSelection;
  const signal = page.viewSignal;
  const stillShowing = () => page.lifetime.alive && page.lifetime.visible && !signal?.aborted
    && page.viewSignal === signal && page.workspace === workspace && page.resultSelection === selection;
  page.busy = true;
  scStatus.textContent = uiText.text("git.op.preparing", { op: label });
  let answer: { review_id: string };
  let dispatched = false;
  try {
    await rememberOperation(page, operationId, operation);
    dispatched = true;
    answer = await postChunkedJson({ workspace_id: workspace, operation_id: operationId, revision, operation },
      body => request<{ review_id: string }>(page, "/operations", "POST", body));
  } catch (error) {
    const httpStatus = statusOf(error);
    const code = (error as { code?: string } | null)?.code;
    const preReview4xx = httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 499 && !isAbort(error) && code !== "reviews.conflict";
    if (!dispatched || code === "projects.directory_read_only" || preReview4xx) forgetUnsentOperation(page, form, operationId);
    if (stillShowing()) {
      await loadSource(page);
      if (stillShowing() && operation.action === "resolve" && typeof operation.path === "string") selection = await openConflict(page, operation.path);
      // Say the refusal after reload. A conflict must be reread after permission changes, before the person submits it again.
      if (stillShowing()) sayRefusal(page, selection?.kind === "conflict" ? page.q("[data-git-conflict-state]") : scStatus, error, workspace, () => {
        if (!stillShowing()) return;
        if (operation.action === "resolve" && typeof operation.path === "string") void openConflict(page, operation.path);
        else void prepare(page, operation, label, source, revision);
      });
    }
    return;
  } finally {
    page.busy = false;
  }
  const prepared = { operationId, action: operation.action, reviewId: answer.review_id,
    ...(typeof operation.message === "string" ? { message: operation.message } : {}) };
  if (page.workspace === workspace && page.lifetime.alive) page.lastPrepared = prepared;
  if (!stillShowing()) return;
  const reviewSelection = selectResult(page, { kind: "review", operationId }, source);
  const current = () => currentResult(page, reviewSelection) && page.lastPrepared === prepared && !page.busy;
  try {
    scStatus.textContent = uiText.text("git.op.review", { op: label });
    q("[data-git-title]").textContent = label;
    q("[data-git-kind]").textContent = uiText.text("git.op.review-kind");
    q("[data-git-scope]").textContent = "";
    diffNotice.textContent = uiText.text("git.op.review-note");
    await showReviews(page);
    if (current()) await afterDecision(page, page.workspace);
  } catch (error) {
    if (current()) { molisWorkRequest.show(scStatus, error, uiText.text("git.error.read-failed")); await loadSource(page); }
  }
}

/** Only the recorded outcome of this page's operation can release its pending review. */
export async function refreshPrepared(page: GitPage): Promise<void> {
  const prepared = page.lastPrepared, epoch = page.generation;
  if (prepared && await loadOperations(page) && active(page, epoch) && !page.busy && (page.lastPrepared === prepared || page.lastPrepared === null)) await refresh(page);
}

/** A review of this workspace was decided: say how it ended and read the repository again. */
export async function afterDecision(page: GitPage, workspaceId: string): Promise<void> {
  const { readText, diffNotice, result } = page;
  if (page.busy || !page.lifetime.visible || !workspaceId || workspaceId !== page.workspace) return;
  // A delayed decision can belong to an earlier index review. Read this operation's own result.
  if (page.lastPrepared) return refreshPrepared(page);
  if (result.getAttribute("aria-busy") === "true") return;
  const selection = page.resultSelection;
  if (selection?.kind === "diff" && selection.preparation.phase === "review") {
    const { reviewId } = selection.preparation;
    try {
      const settled = await readHistory<ResultRow>(page, "/results", { review_id: reviewId });
      if (!currentResult(page, selection)) return;
      const own = settled.items.find(row => row.result.review.review_id === reviewId);
      if (own) diffNotice.textContent = `${outcomeLabel(readText, own.result.outcome)} ${uiText.text("git.decision.reopen")}`;
    } catch (error) { if (currentResult(page, selection)) molisWorkRequest.show(diffNotice, error, uiText.text("git.error.read-failed")); }
  }
  await refresh(page);
}

const toggle = (page: GitPage, button: HTMLElement, form: HTMLElement): void => {
  page.lifetime.listen(button, "click", () => {
    const open = form.hidden;
    form.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) form.querySelector<HTMLElement>("input,select,textarea")?.focus();
  });
};

function pullRequestNote(support: Extract<PrSupportAnswer, { outcome: "pr-support" }>): string {
  switch (support.tool) {
    case "ready": return uiText.text("git.host.pr-ready", { host: support.host ?? "" });
    case "missing": return uiText.text("git.pr.support-missing");
    case "unauthenticated": return uiText.text("git.host.pr-signin", { host: support.host ?? "" });
    case "unsupported":
      if (support.host !== null) return uiText.text("git.host.remote-elsewhere", { host: support.host });
      if (support.local_remote) return uiText.text("git.host.remote-local", { remote: support.local_remote.name, url: support.local_remote.url });
      return uiText.text("git.pr.support-no-remote");
  }
}

/** The pull request form opens after asking what the repository can do about one. */
function installPullRequest(page: GitPage): void {
  const { readText, s, message } = page;
  const form = s("[data-git-pr-form]"), button = s("[data-git-pr-toggle]");
  toggle(page, button, form);
  page.lifetime.listen(s("[data-git-pr-base]"), "change", (event) => { (event.currentTarget as HTMLElement).dataset.chosen = "true"; });
  page.lifetime.listen(button, "click", async () => {
    if (form.hidden) return;
    const epoch = page.generation, note = s("[data-git-pr-support]"), create = s<HTMLButtonElement>("[data-git-pr-create]");
    note.translate = true;
    note.textContent = uiText.text("git.pr.checking");
    create.disabled = true;
    const lines = message.value.trim().split("\n"), title = s<HTMLInputElement>("[data-git-pr-title]"), body = s<HTMLTextAreaElement>("[data-git-pr-body]");
    if (!title.value) title.value = lines[0] || page.summary?.branch || "";
    if (!body.value) body.value = lines.slice(1).join("\n").trim();
    rememberForm(page);
    try {
      const support = await request<PrSupportAnswer>(page, inFolder("/pr-support", page.workspace));
      if (!active(page, epoch)) return;
      note.translate = support.outcome === "pr-support";
      if (support.outcome === "pr-support") note.textContent = pullRequestNote(support);
      else molisWorkRequest.show(note, support, uiText.text("git.error.read-failed"));
      create.disabled = support.outcome !== "pr-support" || support.tool !== "ready";
    } catch (error) { if (active(page, epoch)) { note.translate = false; molisWorkRequest.show(note, error, uiText.text("git.error.read-failed")); } }
  });
  page.lifetime.listen(s("[data-git-pr-create]"), "click", (event) => void prepare(page, {
    action: "pr-create", base: s<HTMLSelectElement>("[data-git-pr-base]").value, title: s<HTMLInputElement>("[data-git-pr-title]").value,
    body: s<HTMLTextAreaElement>("[data-git-pr-body]").value, draft: s<HTMLInputElement>("[data-git-pr-draft]").checked,
  }, operationLabel(readText, "pr-create") ?? "", event.currentTarget as HTMLElement));
}

/** Branch, commit, push, pull and merge: each is prepared for Host review and runs only if approved and the repository has not moved. */
export function installSource(page: GitPage): void {
  const { readText, s, message, scStatus, lifetime } = page;
  const label = (name: string) => operationLabel(readText, name) ?? "";
  const asButton = (event: Event) => event.currentTarget as HTMLElement;
  installConflicts(page);
  lifetime.listen(s("[data-git-operations-more]"), "click", () => void loadOperations(page, true));
  lifetime.listen(s("[data-git-merge]"), "click", (event) => {
    const branch = s<HTMLSelectElement>("[data-git-merge-choice]").value;
    if (branch) void prepare(page, { action: "merge", branch }, uiText.text("git.op.merge-branch", { branch }), asButton(event));
  });
  lifetime.listen(s("[data-git-pull]"), "click", (event) => void prepare(page, { action: "pull" }, label("pull"), asButton(event)));
  toggle(page, s("[data-git-branch-toggle]"), s("[data-git-branch-form]"));
  installPullRequest(page);
  lifetime.listen(s("[data-git-commit-draft]"), "click", () => {
    const entry = page.formDraft?.entry;
    message.value = entry?.value?.suggestion || page.draft;
    rememberForm(page, entry?.value?.suggestion ? { suggestion: "" } : {}); updateDraftButton(page);
    message.focus();
  });
  lifetime.listen(s("[data-git-commit]"), "click", (event) => {
    if (!message.value.trim()) { scStatus.textContent = uiText.text("git.commit.need-message"); message.focus(); return; }
    void prepare(page, { action: "commit", message: message.value }, label("commit"), asButton(event));
  });
  lifetime.listen(s("[data-git-push]"), "click", (event) => {
    const summary = page.summary;
    const remote = summary?.upstream?.split("/")[0] || summary?.remotes.find((item) => item.name === "origin")?.name || summary?.remotes[0]?.name;
    void prepare(page, { action: "push", remote, set_upstream: !summary?.upstream }, label("push"), asButton(event));
  });
  lifetime.listen(s("[data-git-branch-switch]"), "click", (event) => {
    const name = s<HTMLSelectElement>("[data-git-branch-choice]").value;
    if (name) void prepare(page, { action: "branch-switch", name }, uiText.text("git.op.switch-to", { name }), asButton(event));
  });
  lifetime.listen(s("[data-git-branch-create]"), "click", (event) => {
    const field = s<HTMLInputElement>("[data-git-branch-name]"), name = field.value.trim();
    if (!name) { scStatus.textContent = uiText.text("git.branch.need-name"); field.focus(); return; }
    void prepare(page, { action: "branch-create", name, checkout: s<HTMLInputElement>("[data-git-branch-checkout]").checked }, uiText.text("git.op.create-branch", { name }), asButton(event));
  });
}
