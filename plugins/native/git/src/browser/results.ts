import { currentResult } from "./result-selection.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { readHistory, request } from "./page.js";
import type { GitPage } from "./page.js";
import type { ResultRow, Translate } from "./types.js";

const uiText = globalThis.t;

/** How a review ended, or the word itself when it is one the page does not know. */
export function outcomeLabel(_L: Translate, outcome: string): string {
  switch (outcome) {
    case "succeeded": return uiText.text("git.outcome.succeeded");
    case "failed": return uiText.text("git.outcome.failed");
    case "denied": return uiText.text("git.outcome.denied");
    case "cancelled": return uiText.text("git.outcome.cancelled");
    case "expired": return uiText.text("git.outcome.expired");
    case "pending": return uiText.text("git.outcome.pending");
    case "running": return uiText.text("git.outcome.running");
    case "unknown": return uiText.text("git.outcome.unknown");
    default: return outcome;
  }
}

/** How a staging review ended, each sentence by its own key (the same keys `indexResultKey` keeps with the result). */
function summaryText(outcome: string, action: "stage" | "unstage", reconciled: boolean): string {
  switch (outcome) {
    case "succeeded": return action === "stage" ? uiText.text("git.result.summary.staged") : uiText.text("git.result.summary.unstaged");
    case "denied": return uiText.text("git.result.summary.denied");
    case "cancelled": return uiText.text("git.result.summary.cancelled");
    case "expired": return uiText.text("git.result.summary.expired");
    default: return reconciled ? uiText.text("git.result.summary.reconciled") : uiText.text("git.result.summary.failed");
  }
}

const chosen = (page: GitPage): ResultRow | undefined => page.resultRows.find((item) => item.result.review.review_id === page.resultChoice.value);

/** Shows the chosen result: what it did, to which files, who decided it and whether it is kept in the project. */
export function renderResult(page: GitPage): void {
  const { when, q, resultSave, resultStatus } = page;
  const row = chosen(page), item = row?.saved?.result || row?.result;
  resultSave.disabled = page.resultSaving || !row || Boolean(row.saved || row.unavailable);
  q("[data-git-result-summary]").textContent = item ? summaryText(item.outcome, item.review.action === "unstage" ? "unstage" : "stage", Boolean(item.review.reconciliation)) : "";
  q("[data-git-result-paths]").textContent = item?.review.paths.join(uiText.text("git.list.joiner")) || "";
  const reconciliation = item?.review.reconciliation;
  q("[data-git-result-provenance]").textContent = item
    ? uiText.text("git.result.decided", { who: item.review.decided_by || uiText.text("git.result.no-decider"), when: item.review.decided_at ? when(item.review.decided_at) : uiText.text("git.result.no-time") })
      + (reconciliation ? uiText.text("git.result.checked", { who: reconciliation.actor_id, when: when(reconciliation.at), why: reconciliation.reason })
        : item.review.failure_reason ? uiText.text("git.result.original", { why: (item.review.failure_reason) }) : "")
    : "";
  resultStatus.textContent = row?.unavailable ? (row.unavailable) : row?.saved ? uiText.text("git.result.saved", { version: row.saved.reference.version }) : row ? uiText.text("git.result.unsaved") : uiText.text("git.result.none");
}

/** Forgets the results (another workspace, or none): the list is empty and says so. */
export function clearResults(page: GitPage): void {
  page.resultsTicket++;
  page.resultRows = [];
  page.resultCursor = null;
  page.q("[data-git-results-more]").hidden = true;
  page.resultChoice.replaceChildren();
  renderResult(page);
}

export async function loadResults(page: GitPage, append = false, signal = page.viewSignal): Promise<void> {
  const pending = readResults(page, append, signal);
  page.resultsReading = pending;
  try { await pending; }
  finally { if (page.resultsReading === pending) page.resultsReading = undefined; }
}

async function readResults(page: GitPage, append: boolean, signal: AbortSignal | undefined): Promise<void> {
  const { readText, when, resultChoice, resultSave, resultStatus } = page;
  const selection = page.resultSelection;
  if (selection?.kind !== "history" || signal?.aborted || append && !page.resultCursor) return;
  const serial = ++page.resultsTicket, more = page.q<HTMLButtonElement>("[data-git-results-more]");
  const current = () => !signal?.aborted && currentResult(page, selection) && serial === page.resultsTicket;
  resultSave.disabled = true;
  more.disabled = true;
  try {
    const pageSize = append ? 30 : Math.max(30, page.resultRows.length);
    let data = await readHistory<ResultRow>(page, "/results", { cursor: append ? page.resultCursor : null, page_size: pageSize }, signal);
    if (!current() || data.workspace.workspace_id !== page.workspace) return;
    const rows = [...data.items];
    // Newly settled reviews can move the selected row onto a later page while the history is open.
    while (!append && data.next_cursor && resultChoice.value && !rows.some(row => row.result.review.review_id === resultChoice.value)) {
      data = await readHistory<ResultRow>(page, "/results", { cursor: data.next_cursor, page_size: 30 }, signal);
      if (!current() || data.workspace.workspace_id !== page.workspace) return;
      rows.push(...data.items);
    }
    const selectedId = resultChoice.value;
    page.resultRows = append ? page.resultRows.concat(rows) : rows;
    if (!append) resultChoice.replaceChildren();
    for (const row of rows) {
      const item = row.result, option = document.createElement("option");
      option.value = item.review.review_id;
      const shown = item.review.reconciliation ? uiText.text("git.result.checked-none") : outcomeLabel(readText, item.outcome);
      option.textContent = `${item.review.action === "stage" ? uiText.text("git.action.stage") : uiText.text("git.action.unstage")} · ${shown} · ${item.review.paths.join(uiText.text("git.list.joiner"))} · ${when(item.review.requested_at)}`;
      resultChoice.append(option);
    }
    page.resultCursor = data.next_cursor;
    more.hidden = data.next_cursor === null;
    if (page.resultRows.some((row) => row.result.review.review_id === selectedId)) resultChoice.value = selectedId;
    resultChoice.disabled = !page.resultRows.length;
    renderResult(page);
  } catch (error) {
    if (current()) {
      if (!append) {
        page.resultRows = [];
        page.resultCursor = null;
        resultChoice.replaceChildren();
        resultChoice.disabled = true;
        more.hidden = true;
      }
      renderResult(page);
      resultStatus.textContent = (messageOf(error));
    }
  } finally {
    if (current()) more.disabled = false;
  }
}

/** Archiving changes the saved reference of a settled row. Other workspaces and unopened pages need no read. */
export async function reloadSavedResults(page: GitPage, ids: readonly string[], signal: AbortSignal): Promise<void> {
  const selection = page.resultSelection;
  // Finish the requested page before refreshing a row it may contain.
  await page.resultsReading;
  if (!currentResult(page, selection) || signal.aborted) return;
  const ticket = page.resultsTicket;
  for (const row of page.resultRows.filter(item => ids.includes(item.result.review.review_id))) {
    const data = await readHistory<ResultRow>(page, "/results", { review_id: row.result.review.review_id }, signal);
    if (signal.aborted || !currentResult(page, selection) || ticket !== page.resultsTicket) return;
    const updated = data.items[0];
    if (updated && data.workspace.workspace_id === page.workspace) {
      page.resultRows[page.resultRows.indexOf(row)] = updated;
      if (page.resultChoice.value === updated.result.review.review_id) renderResult(page);
    }
  }
}

/** Keeps the chosen result in the project when the person asks. */
async function saveResult(page: GitPage): Promise<void> {
  const { resultSave, resultStatus } = page;
  const row = chosen(page), selection = page.resultSelection;
  if (!row || row.saved || row.unavailable || page.resultSaving || selection?.kind !== "history") return;
  const id = page.workspace, reviewId = row.result.review.review_id;
  const showingSaved = () => currentResult(page, selection) && chosen(page)?.result.review.review_id === reviewId;
  page.resultSaving = true;
  resultSave.disabled = true;
  resultStatus.textContent = uiText.text("git.result.saving");
  let failure: unknown;
  try {
    const saved = await request<NonNullable<ResultRow["saved"]>>(page, "/results", "POST", { workspace_id: id, review_id: reviewId });
    // An accepted save belongs to its result, even if the directory refreshed or another row is now shown.
    if (id === page.workspace) {
      const current = page.resultRows.find(item => item.result.review.review_id === reviewId);
      if (current) current.saved = saved;
    }
  } catch (error) { failure = error; }
  finally {
    page.resultSaving = false;
    if (page.lifetime.alive && page.lifetime.visible && page.resultSelection?.kind === "history") renderResult(page);
    if (failure && showingSaved()) resultStatus.textContent = uiText.text("git.result.save-failed", { reason: messageOf(failure) });
  }
}

export function installResults(page: GitPage): void {
  page.lifetime.listen(page.q("[data-git-results-more]"), "click", () => void loadResults(page, true));
  page.lifetime.listen(page.resultChoice, "change", () => renderResult(page));
  page.lifetime.listen(page.resultSave, "click", () => void saveResult(page));
}
